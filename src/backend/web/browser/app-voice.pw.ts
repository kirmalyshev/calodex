// The composers' mic (#570; on-device only since calodex_app#4105): through the browser's own speech
// recognition, and only when BOTH hold — the server's `voice.input` switch (`voiceInputOnDevice` on
// the profile) and `SpeechRecognition.available({ processLocally: true })` answering "available".
// Anything else (no API, "downloadable", "unavailable") is today's composer, no button.
// With a stubbed recognizer a result lands in the field and is NOT sent.
import { expect, logMeal, sessionToken, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
/** A recognizer whose on-device pack is installed: `available()` answers "available". */
const recognizer = (body: string, availability = "available") => `
  window.SpeechRecognition = window.webkitSpeechRecognition = class {
    static available(o) { window.__asked = o; return Promise.resolve(${JSON.stringify(availability)}); }
    ${body}
  };`;
const STUB = recognizer(`
    start() { window.__local = this.processLocally; window.__continuous = this.continuous; setTimeout(() => {
      this.onresult({ results: [[{ transcript: "chicken salad and orange juice" }]] });
      this.onend();
    }, 20); }
    stop() { this.onend(); }`);
/** Hears `words`, then keeps listening until stopped — the continuous session the boards draw. */
const hears = (words: string) => recognizer(`
    start() { window.__starts = (window.__starts ?? 0) + 1; setTimeout(() => this.onresult({ results: [[{ transcript: ${JSON.stringify(words)} }]] }), 20); }
    stop() { window.__stops = (window.__stops ?? 0) + 1; this.onend(); }`);

// The admin's flip has no test backdoor: the profile answer itself is rewritten, the way
// `withProfile` in app-referral.pw.ts does it — the screen reads the same contract field.
async function voiceOn(page: import("@playwright/test").Page, extra: Record<string, unknown> = {}) {
  await page.route("**/api/v1/profile", async (route) => {
    const res = await route.fetch();
    const body = await res.json() as Record<string, any>;
    Object.assign(body, { voiceInputOnDevice: true }, extra);
    await route.fulfill({ response: res, json: body });
  });
}

// A test that ends on a route change (Home refetches the profile) could finish while `voiceOn`'s
// handler is mid-fetch, and teardown disposed the response under it. Wait for in-flight handlers.
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll(); });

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

  // calodex_app#4350: Home's composer takes Chat's shape (radius 17, Send inside .cfield) even in
  // a browser without voice, arms Send on input, and anchors Send to the bottom on multiline.
  test("Home composer keeps Send inside at radius 17 and bottom-anchored without voice", async ({ inWebApp: page }) => {
    await logMeal(page);
    await page.goto("/#/");
    const box = page.locator("form.comp .cfield textarea.box");
    const cfield = page.locator("form.comp .cfield");
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(box).toBeVisible();
    await expect(send).toBeVisible();
    const initial = await page.evaluate(`(() => {
      const f = document.querySelector("form.comp .cfield").getBoundingClientRect();
      const b = document.querySelector("form.comp .cfield textarea.box");
      const s = document.querySelector("form.comp .cfield button.ib.p").getBoundingClientRect();
      return { radius: getComputedStyle(b).borderRadius, f, s };
    })()`) as { radius: string; f: { left: number; right: number; top: number; bottom: number }; s: { left: number; right: number; top: number; bottom: number } };
    expect(initial.radius).toBe("17px");
    expect(initial.s.left).toBeGreaterThanOrEqual(initial.f.left);
    expect(initial.s.right).toBeLessThanOrEqual(initial.f.right + 0.5);
    await expect(cfield).not.toHaveClass(/\bon\b/);
    await box.fill("two eggs and a slice of rye bread with butter\nplus a small yogurt\nand coffee with milk");
    await expect(cfield).toHaveClass(/\bon\b/);
    const multi = await page.evaluate(`(() => {
      const f = document.querySelector("form.comp .cfield").getBoundingClientRect();
      const s = document.querySelector("form.comp .cfield button.ib.p").getBoundingClientRect();
      return { fieldH: f.height, fieldBottom: f.bottom, sendBottom: s.bottom };
    })()`) as { fieldH: number; fieldBottom: number; sendBottom: number };
    expect(multi.fieldH).toBeGreaterThan(60);
    expect(multi.sendBottom).toBeCloseTo(multi.fieldBottom, 0);
    await box.fill("");
    await expect(cfield).not.toHaveClass(/\bon\b/);
  });

  // calodex_app#4350: Chat's multiline composer anchors paperclip and Send to the bottom even without voice.
  test("Chat multiline composer anchors paperclip and Send to the bottom without voice", async ({ inWebApp: page }) => {
    const box = page.locator(".cfield textarea.box");
    await expect(box).toBeVisible();
    await box.fill("two eggs and a slice of rye bread with butter\nplus a small yogurt\nand coffee with milk");
    const m = await page.evaluate(`(() => {
      const f = document.querySelector(".compose .cfield").getBoundingClientRect();
      const clip = document.querySelector(".compose .ib:has(.i-paperclip)").getBoundingClientRect();
      const s = document.querySelector(".compose .cfield .ib.p").getBoundingClientRect();
      return { fieldH: f.height, fieldBottom: f.bottom, clipBottom: clip.bottom, sendBottom: s.bottom };
    })()`) as { fieldH: number; fieldBottom: number; clipBottom: number; sendBottom: number };
    expect(m.fieldH).toBeGreaterThan(60);
    expect(m.clipBottom).toBeCloseTo(m.fieldBottom, 0);
    // The 44px tap target reaches 4px past the field, so its 36px disc ends on the field's line.
    expect(m.sendBottom).toBeCloseTo(m.fieldBottom + 4, 0);
  });

  // calodex_app#4350 (review of calodex#1115): Home's longer placeholder must wrap whole at 390
  // and 1440 rather than clipping mid-word under Chrome's `textarea::placeholder { nowrap }`.
  test("Home placeholder reads whole at 390 and 1440 without mid-word clipping", async ({ inWebApp: page }) => {
    await logMeal(page);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/#/");
      const box = page.locator("form.comp .cfield textarea.box");
      await expect(box).toBeVisible();
      const m = await page.evaluate(`(() => {
        const b = document.querySelector("form.comp .cfield textarea.box");
        const cs = getComputedStyle(b);
        const ph = getComputedStyle(b, "::placeholder");
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = cs.font;
        const textW = ctx.measureText(b.placeholder).width;
        const innerW = b.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        const padV = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
        const lineH = parseFloat(cs.lineHeight);
        return { whiteSpace: ph.whiteSpace, textW, innerW, clientH: b.clientHeight, scrollH: b.scrollHeight, padV, lineH };
      })()`) as { whiteSpace: string; textW: number; innerW: number; clientH: number; scrollH: number; padV: number; lineH: number };
      expect(m.whiteSpace).not.toBe("nowrap");
      expect(m.scrollH).toBeLessThanOrEqual(m.clientH + 1);
      if (m.textW > m.innerW) {
        expect(m.clientH).toBeGreaterThanOrEqual(m.padV + m.lineH * 2 - 2);
      }
    }
  });
});

test.describe("the flag on", () => {
  test.use({ userAgent: SAFARI });
  for (const answer of ["downloadable", "downloading", "unavailable"]) {
    test(`no mic when the on-device pack is ${answer}`, async ({ inWebApp: page }) => {
      await voiceOn(page);
      await page.addInitScript(recognizer("start() {} stop() {}", answer));
      await page.reload();
      await expect(page.locator(".thread, .chat").first()).toBeVisible();
      await expect.poll(() => page.evaluate("window.__asked?.processLocally")).toBe(true);
      await expect(page.locator(".vmic")).toHaveCount(0);
    });
  }

  // Safari, and a Chrome without the on-device API: a constructor with no `available()`.
  test("no mic when the recognizer has no available()", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(`window.SpeechRecognition = window.webkitSpeechRecognition = class { start() {} stop() {} };`);
    await page.reload();
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(page.locator(".vmic")).toHaveCount(0);
  });

  test("no mic when available() rejects, and the composer still sends", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(`window.SpeechRecognition = class { static available() { window.__asked = true; return Promise.reject(new Error("x")); } start() {} stop() {} };`);
    await page.reload();
    await expect.poll(() => page.evaluate("window.__asked")).toBe(true);
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(page.locator(".vmic")).toHaveCount(0);
  });

  test("a denied permission crosses the mic out and says where to turn it on", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(recognizer(`
      start() { setTimeout(() => this.onerror({ error: "not-allowed" }), 20); }
      stop() {}`));
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(page.getByRole("button", { name: "Microphone blocked" })).toBeVisible();
    await expect(page.locator(".vmic-note")).toContainText("Microphone access is off");
  });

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
    expect(await page.evaluate("[window.__local, window.__continuous]")).toEqual([true, true]);
  });

  test("with words typed the mic sits left of Send, and the words are appended after a space", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("and a banana"));
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    await box.fill("Flat white");
    const mic = page.getByRole("button", { name: "Speak instead of typing" });
    const send = page.getByRole("button", { name: "Send" });
    await expect(mic).toBeVisible();
    await expect(send).toBeVisible();
    expect((await mic.boundingBox())!.x).toBeLessThan((await send.boundingBox())!.x);
    await mic.click();
    await expect(box).toHaveValue("Flat white and a banana");
  });

  test("listening: ✕ in the paperclip's slot, the waveform, ✓ in Send's; ✕ puts the field back", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("and a banana"));
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    await box.fill("Flat white");
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("Flat white and a banana");
    await expect(page.getByRole("button", { name: "Add a photo" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Send" })).toBeHidden();
    await expect(page.locator(".vmic-wave i")).toHaveCount(6);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(box).toHaveValue("Flat white");
    await expect(page.getByRole("button", { name: "Add a photo" })).toBeVisible();
    await expect(page.locator(".vmic-wave")).toBeHidden();
    expect(await page.evaluate("window.__stops")).toBe(1);
  });

  test("✓ keeps the words, and Esc is ✓", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("two eggs");
    await page.getByRole("button", { name: "Stop listening" }).click();
    await expect(box).toHaveValue("two eggs");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("two eggs two eggs");
    await box.press("Escape");
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeHidden();
    await expect(box).toHaveValue("two eggs two eggs");
  });

  test("from the keyboard, Shift+Tab reaches ✕ still listening, and ✕ restores", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    await box.fill("Toast");
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("Toast two eggs");
    await box.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(box).toHaveValue("Toast");
  });

  // calodex_app#4352: the incoming ✕ must be focusable from the crossfade's first frame. A long
  // transition delay makes the old visibility race deterministic rather than a one-in-twenty CI flake.
  test("Shift+Tab reaches the incoming ✕ during the crossfade", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    await box.fill("Toast");
    // The shell's CSP refuses a new inline style, so the test inserts into the sheet the page
    // already served under its nonce rather than weakening the policy.
    await page.evaluate(`(() => {
      const sheet = [...document.styleSheets].find((s) => {
        try { return [...s.cssRules].some((r) => r.cssText.includes(".compose .ib")); } catch { return false; }
      });
      if (!sheet) throw new Error("composer sheet missing");
      sheet.insertRule(".compose .ib { transition-delay: 10s !important; }", sheet.cssRules.length);
    })()`);
    expect(await page.evaluate(`getComputedStyle(document.querySelector(".compose .ib:has(.i-paperclip)")).transitionDelay`)).toBe("10s");
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("Toast two eggs");
    await box.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(box).toHaveValue("Toast");
  });

  // Home awaits the save before it clears the field: a session still running then would write
  // words into a field about to be wiped. The recognizer must already be stopped when the composer's submit runs.
  test("Enter while listening on Home stops the session before the send", async ({ inWebApp: page }) => {
    await voiceOn(page, { hasLoggedMeal: true });
    await page.addInitScript(recognizer(`
      start() { setTimeout(() => this.onresult({ results: [[{ transcript: "two eggs" }]] }), 20); }
      stop() { window.__stopped = true; this.onend(); }`));
    await page.reload();
    await page.evaluate("location.hash = '#/'");
    // A document listener runs after the form's own: it sees the state the composer's submit saw.
    await page.evaluate("document.addEventListener('submit', () => { window.__stoppedAtSubmit = window.__stopped === true; })");
    const box = page.locator("form.comp textarea.box");
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("two eggs");
    await expect(page.locator("form.comp .cfield")).toHaveClass(/\bon\b/);
    await box.press("Enter");
    await expect.poll(() => page.evaluate("window.__stoppedAtSubmit")).toBe(true);
  });

  // The waveform follows the input level (calodex_app#4105): `getUserMedia` after the recognizer's
  // `onstart`, an AnalyserNode drives the bars, and the session's end closes every track and the context.
  const METER = (gum: "resolve" | "reject") => recognizer(`
      start() { setTimeout(() => this.onstart?.(), 10); setTimeout(() => this.onresult({ results: [[{ transcript: "two eggs" }]] }), 30); }
      stop() { this.onend(); }`) + `
    window.__gum = 0; window.__trackStops = 0; window.__ctxClosed = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.__gum++;
      ${gum === "reject" ? 'throw new DOMException("no", "NotAllowedError");' : ""}
      return { getTracks: () => [{ stop: () => { window.__trackStops++; } }] };
    };
    window.AudioContext = class {
      createAnalyser() { let t = 0; return { fftSize: 256, getByteTimeDomainData(b) { t++; for (let i = 0; i < b.length; i++) b[i] = 128 + Math.round(60 * Math.sin(i + t)); } }; }
      createMediaStreamSource() { return { connect() {} }; }
      resume() { return Promise.resolve(); }
      close() { window.__ctxClosed++; return Promise.resolve(); }
    };`;
  const barHeights = (page: import("@playwright/test").Page) =>
    page.evaluate("[...document.querySelectorAll('.vmic-wave i')].map((b) => b.style.height).join(',')");

  for (const end of ["Stop listening", "Cancel"]) {
    test(`the bars follow the level, and ${end} closes the stream`, async ({ inWebApp: page }) => {
      await voiceOn(page);
      await page.addInitScript(METER("resolve"));
      await page.reload();
      await page.getByRole("button", { name: "Speak instead of typing" }).click();
      await expect.poll(() => barHeights(page)).toMatch(/^\d+px(,\d+px){5}$/);
      await page.getByRole("button", { name: end }).click();
      await expect.poll(() => page.evaluate("[window.__gum, window.__trackStops, window.__ctxClosed]")).toEqual([1, 1, 1]);
      expect(await barHeights(page)).toBe(",,,,,");
    });
  }

  test("a refused getUserMedia keeps the bars static and keeps listening", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(METER("reject"));
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect.poll(() => page.evaluate("window.__gum")).toBe(1);
    await expect(page.locator(".cfield textarea.box")).toHaveValue("two eggs");
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
    expect(await barHeights(page)).toBe(",,,,,");
  });

  test("an AudioContext that throws closes the stream and keeps listening", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(METER("resolve") + `window.AudioContext = class { constructor() { throw new Error("no audio"); } };`);
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect.poll(() => page.evaluate("window.__trackStops")).toBe(1);
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
    expect(await barHeights(page)).toBe(",,,,,");
  });

  test("a stream that opens after ✕ is closed at once and draws nothing", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(METER("resolve") + `
      navigator.mediaDevices.getUserMedia = () => { window.__gum++; return new Promise((res) => { window.__openStream = () => res({ getTracks: () => [{ stop: () => { window.__trackStops++; } }] }); }); };`);
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect.poll(() => page.evaluate("window.__gum")).toBe(1);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.evaluate("window.__openStream()");
    await expect.poll(() => page.evaluate("window.__trackStops")).toBe(1);
    expect(await page.evaluate("window.__ctxClosed")).toBe(0);
    expect(await barHeights(page)).toBe(",,,,,");
  });

  test("prefers-reduced-motion opens no stream and keeps the bars static", async ({ inWebApp: page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await voiceOn(page);
    await page.addInitScript(METER("resolve"));
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(page.locator(".cfield textarea.box")).toHaveValue("two eggs");
    expect(await page.evaluate("window.__gum")).toBe(0);
    expect(await barHeights(page)).toBe(",,,,,");
  });

  test("reaching the 500 clip stops listening", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("eggs ".repeat(120)));
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(page.locator(".cfield textarea.box")).toHaveValue("eggs ".repeat(100));
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeHidden();
    expect(await page.evaluate("window.__stops")).toBe(1);
  });

  test("Home gets the same mic: ✓ keeps the words in Home's field, Send logs them", async ({ inWebApp: page }) => {
    // A logged meal already: Home's composer, not the first-meal ask card.
    await voiceOn(page, { hasLoggedMeal: true });
    await page.addInitScript(hears("two boiled eggs"));
    await page.reload();
    await page.evaluate("location.hash = '#/'");
    const box = page.locator("form.comp textarea.box");
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("two boiled eggs");
    await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(page.locator(".vmic-wave i")).toHaveCount(6);
    await page.getByRole("button", { name: "Stop listening" }).click();
    await expect(box).toHaveValue("two boiled eggs");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(box).toHaveValue("");
    await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  });

  // calodex_app#4104: the field's blur stops listening, so the stop press must not take focus from
  // it — or the blur stops first and the click reads "not listening" and starts again.
  // Nothing is heard, so the field stays empty and the mic keeps Send's slot: a blur-stop followed
  // by a restarting click would leave it listening, which is what this catches.
  test("stopping with the field focused stops, and does not restart", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(recognizer(`
        start() { window.__starts = (window.__starts ?? 0) + 1; }
        stop() { this.onend(); }`));
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await page.locator(".cfield textarea.box").focus();
    await page.getByRole("button", { name: "Stop listening" }).click();
    await expect(page.getByRole("button", { name: "Speak instead of typing" })).toBeVisible();
    expect(await page.evaluate("window.__starts")).toBe(1);
  });

  test("leaving the screen stops the recognizer", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(page.locator(".cfield textarea.box")).toHaveValue("two eggs");
    await page.evaluate("location.hash = '#/'");
    await expect.poll(() => page.evaluate("window.__stops")).toBe(1);
    // Home drawn: its profile refetch has landed before the test ends.
    await expect(page.getByRole("button", { name: "Upload a photo" })).toBeVisible();
  });

  // calodex_app#4336 WEB-9: the mic must not clobber Chat's per-state placeholder with what the
  // field held when it attached — the focus sheet's prompt is "Say what was wrong", and a sync
  // (the recognizer resolving, a keystroke, a cancel) has to leave it standing.
  test("a focused meal's composer keeps its own placeholder once the mic arrives", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await logMeal(page);
    const day = await page.request.get("/api/v1/diary/day", {
      headers: { authorization: `Bearer ${await sessionToken(page)}` },
    });
    const mealId = ((await day.json()) as { meals: { id: string }[] }).meals[0]!.id;
    await page.reload();
    await page.evaluate(`location.hash = '#/chat?focus=${mealId}'`);
    const box = page.locator(".cfield textarea.box");
    await expect(page.getByRole("button", { name: "Speak instead of typing" })).toBeVisible();
    await expect(box).toHaveAttribute("placeholder", "Say what was wrong");
    // A sync cycle (type, listen, cancel) still ends on the focus prompt, not a stale snapshot.
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("two eggs");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(box).toHaveAttribute("placeholder", "Say what was wrong");
  });

  // calodex_app#4336 WEB-10: a focused meal's update owns the box — while it runs the placeholder
  // says so, Send is off, and the mic is gone, so nothing can be dictated into a locked composer.
  test("an updating meal's composer locks the mic out", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await logMeal(page);
    const day = await page.request.get("/api/v1/diary/day", {
      headers: { authorization: `Bearer ${await sessionToken(page)}` },
    });
    const mealId = ((await day.json()) as { meals: { id: string }[] }).meals[0]!.id;
    // The update's queue POST never answers inside the test: the job stays running the whole time.
    await page.route("**/api/v1/meals/update/queue", () => {});
    await page.reload();
    await page.evaluate(`location.hash = '#/meal/${mealId}'`);
    await page.getByRole("button", { name: "Meal actions" }).click();
    await page.getByRole("button", { name: "Re-read the photo" }).click();
    await page.evaluate(`location.hash = '#/chat?focus=${mealId}'`);
    const box = page.locator(".cfield textarea.box");
    await expect(box).toHaveAttribute("placeholder", "This meal is updating");
    // The slot is never empty (v-rv1106, iOS does the same): Send shows, disabled, even with
    // NOTHING typed — the lock reads as a locked send, not as a missing control.
    await expect(box).toHaveValue("");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await box.fill("half the rice");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    // No mic beside Send in a locked box, so the field keeps no padding for one either.
    expect(await page.evaluate("document.querySelector('.compose .cfield').classList.contains('beside')")).toBe(false);
    // The mic button is in the tree (its fade is the crossfade's) but gone for every purpose:
    // invisible, disabled, and not the start of a session.
    const mic = page.locator(".vmic");
    await expect(mic).toBeHidden();
    await expect(mic).toBeDisabled();
  });

  // calodex_app#4336 WEB-10, v-rv1106's filter: the lock is the iOS one — only a job still
  // reading or waiting owns the box. A FAILED job is over: the composer answers again.
  test("a failed update does not lock the composer", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await logMeal(page);
    const day = await page.request.get("/api/v1/diary/day", {
      headers: { authorization: `Bearer ${await sessionToken(page)}` },
    });
    const mealId = ((await day.json()) as { meals: { id: string }[] }).meals[0]!.id;
    // The update's queue POST fails at once, without reaching the server: the job settles failed
    // before the chat draws. `route.fetch()` here really sent the correction first (calodex_app#4347).
    await page.route("**/api/v1/meals/update/queue", async (route) => {
      await route.fulfill({ status: 500, body: "{}" });
    });
    await page.reload();
    await page.evaluate(`location.hash = '#/meal/${mealId}'`);
    await page.getByRole("button", { name: "Meal actions" }).click();
    await page.getByRole("button", { name: "Re-read the photo" }).click();
    await page.waitForTimeout(800);
    await page.evaluate(`location.hash = '#/chat?focus=${mealId}'`);
    const box = page.locator(".cfield textarea.box");
    await expect(box).toHaveAttribute("placeholder", "Say what was wrong");
    const mic = page.locator(".vmic");
    await expect(mic).toBeVisible();
    await expect(mic).toBeEnabled();
  });

  // calodex_app#4347: when the running update FAILS while Chat is already open, the composer's
  // live state must re-arm on the next keystroke — Send enabled again, not accent-coloured but
  // disabled until some later draw. #4344's settle redraw is held open below, so this cannot pass
  // on that redraw: only `arm()` recomputing the lock enables Send.
  test("a failed update unlocks Send on the next keystroke", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await logMeal(page);
    const day = await page.request.get("/api/v1/diary/day", {
      headers: { authorization: `Bearer ${await sessionToken(page)}` },
    });
    const mealId = ((await day.json()) as { meals: { id: string }[] }).meals[0]!.id;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/v1/meals/update/queue", async (route) => {
      await gate;
      await route.fulfill({ status: 500, body: "{}" });
    });
    let holdMessages = false;
    let releaseMessages!: () => void;
    const messagesGate = new Promise<void>((resolve) => { releaseMessages = resolve; });
    await page.route((url) => url.pathname.endsWith("/api/v1/messages"), async (route) => {
      if (route.request().method() === "GET" && holdMessages) await messagesGate;
      await route.fallback();
    });
    await page.reload();
    await page.evaluate(`location.hash = '#/meal/${mealId}'`);
    await page.getByRole("button", { name: "Meal actions" }).click();
    const queued = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/meals/update/queue"));
    await page.getByRole("button", { name: "Re-read the photo" }).click();
    await queued;
    await page.evaluate(`location.hash = '#/chat?focus=${mealId}'`);
    const box = page.locator(".cfield textarea.box");
    const send = page.getByRole("button", { name: "Send" });
    await expect(box).toHaveAttribute("placeholder", "This meal is updating");
    await expect(send).toBeDisabled();
    const failed = page.waitForResponse((r) => r.url().endsWith("/meals/update/queue") && r.status() === 500);
    holdMessages = true;
    release();
    await failed;
    // The job settles through its own polling, not on the response itself: refill and re-check
    // until the next keystroke after that settle lands.
    try {
      await expect(async () => {
        await box.fill("half the rice");
        await expect(send).toBeEnabled();
      }).toPass();
      await expect(page.locator(".vmic")).toBeVisible();
    } finally {
      releaseMessages();
    }
  });

  // calodex_app#4367: a starter or suggestion turn is the same composer lock as a typed send —
  // Send drawn disabled, the mic gone — even though the words never passed through the field.
  test("a starter turn draws the typed-send lock", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    let releasePost!: () => void;
    const postGate = new Promise<void>((resolve) => { releasePost = resolve; });
    await page.route("**/api/v1/messages", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      // Held open: the turn stays out for the whole assertion.
      await postGate;
      return route.fallback();
    });
    await page.reload();
    const mic = page.locator(".vmic");
    // The mic itself is proof the on-device check has answered: before it, `sync` is a no-op and
    // the starter would race the recognizer rather than the composer's lock.
    await expect(mic).toBeVisible();
    try {
      await page.locator(".opts .opt").first().click();
      const send = page.getByRole("button", { name: "Send", exact: true });
      await expect(send).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(mic).toBeHidden();
    } finally {
      releasePost();
    }
  });

  // v-rv1116: Log it is a tapped turn too. Holding its confirm keeps the turn out, and the
  // composer must read exactly as a typed send does — Send drawn disabled, the mic gone.
  test("a proposal's Log it draws the typed-send lock", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    const mic = page.locator(".vmic");
    await expect(mic).toBeVisible();
    await box.fill("two boiled eggs");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("button", { name: "Log it", exact: true })).toBeVisible();
    await expect(mic).toBeVisible();
    let releaseConfirm!: () => void;
    const confirmGate = new Promise<void>((resolve) => { releaseConfirm = resolve; });
    await page.route("**/api/v1/meals/pending/*/confirm", async (route) => {
      await confirmGate;
      return route.fallback();
    });
    try {
      await page.getByRole("button", { name: "Log it", exact: true }).click();
      const send = page.getByRole("button", { name: "Send", exact: true });
      await expect(send).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(mic).toBeHidden();
    } finally {
      releaseConfirm();
    }
  });

  // v-rv1116: takeTurn disables every control, the attachment ✕ included. Re-arming the composer
  // mid-turn must not rebuild that chip with a live ✕; removing it now loses nothing the turn sends.
  test("an attachment cancel stays disabled while a tapped turn is out", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    let releasePost!: () => void;
    const postGate = new Promise<void>((resolve) => { releasePost = resolve; });
    await page.route("**/api/v1/messages", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await postGate;
      return route.fallback();
    });
    await page.reload();
    const mic = page.locator(".vmic");
    await expect(mic).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles(FIXTURE);
    const cancel = page.locator(".chips .chip button").first();
    await expect(cancel).toBeEnabled();
    try {
      await page.locator(".opts .opt").first().click();
      await expect(cancel).toBeDisabled();
      // With a file attached the same button is rightly NAMED "Send the photo"; the lock is the
      // control's state, not that accessible name.
      const send = page.locator(".cfield button[type=submit]");
      await expect(send).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(mic).toBeHidden();
    } finally {
      releasePost();
    }
  });

  // The kept line's own Resend starts the same lock without `sendText`: the composer still reads
  // as a locked send, never as a live mic that the turn merely disabled.
  test("a kept line's Resend draws the typed-send lock", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await logMeal(page);
    const day = await page.request.get("/api/v1/diary/day", {
      headers: { authorization: `Bearer ${await sessionToken(page)}` },
    });
    const mealId = ((await day.json()) as { meals: { id: string }[] }).meals[0]!.id;
    let tries = 0;
    let hold = false;
    let releasePost!: () => void;
    const postGate = new Promise<void>((resolve) => { releasePost = resolve; });
    await page.route("**/api/v1/messages", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      if (hold) {
        await postGate;
        return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "analysis-failed" }) });
      }
      tries++;
      if (tries === 1) return route.abort("connectionreset");
      if (tries === 2) {
        return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "analysis-failed" }) });
      }
      return route.fallback();
    });
    await page.goto(`/#/chat?focus=${mealId}`);
    // Like every spec above: the recognizer is an init script, so it exists only after a real
    // document load. A hash-only `goto` is no load, and without the mic this test proves nothing.
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    await box.fill("half the rice");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const resend = page.locator(".thread li.me").getByRole("button", { name: "Resend", exact: true }).first();
    await expect(resend).toBeVisible();
    // The failed line can be drawn while its own first turn is still settling, and that turn is
    // itself a composer lock. Wait for the live mic, so the assertion below reads THIS Resend's
    // draw rather than the first send's.
    const mic = page.locator(".vmic");
    await expect(mic).toBeVisible();
    // A correction's Resend first re-reads the server's running jobs. Hold THAT read, so the turn
    // is still out while the composer's draw is asserted rather than racing IndexedDB's unhold.
    let releaseJobs!: () => void;
    const jobsGate = new Promise<void>((resolve) => { releaseJobs = resolve; });
    await page.route("**/api/v1/jobs?*", async (route) => {
      await jobsGate;
      await route.fallback();
    });
    hold = true;
    try {
      // Not forced: the click waits until the row has finished sliding to its place.
      await resend.click();
      const send = page.getByRole("button", { name: "Send", exact: true });
      await expect(send).toBeVisible();
      await expect(send).toBeDisabled();
      await expect(mic).toBeHidden();
    } finally {
      releaseJobs();
      releasePost();
    }
  });

  // calodex_app#4347, v-rv1107: the lock is not only the meal-update job. While THIS composer's
  // own turn is out its send is disabled, so the mic that would fill its box is locked out too.
  test("the mic stays locked while its own turn is out", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.route("**/api/v1/messages", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      // Held open: the turn stays out for the whole assertion.
    });
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    const send = page.getByRole("button", { name: "Send", exact: true });
    const mic = page.locator(".vmic");
    await expect(mic).toBeVisible();
    await box.fill("two boiled eggs");
    await send.click();
    await expect(box).toHaveValue("");
    await expect(send).toBeDisabled();
    await expect(mic).toBeHidden();
  });

  // The same lock must RELEASE cleanly: once the turn is back, an empty composer is the mic's
  // slot again — not an enabled Send over nothing, with the mic still hidden by the lock's draw.
  test("the mic returns when its own turn settles", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    const send = page.getByRole("button", { name: "Send", exact: true });
    const mic = page.locator(".vmic");
    await box.fill("two boiled eggs");
    await send.click();
    await expect(box).toBeEnabled();
    await expect(page.locator(".thread li.me", { hasText: "two boiled eggs" })).toBeVisible();
    await expect(mic).toBeVisible();
    await expect(mic).toBeEnabled();
    await expect(send).toBeHidden();
  });

  // calodex_app#4336 X-1 (web half): the control pairs crossfade over 150 ms instead of
  // display-swapping. The computed style is the deterministic half of that proof; the screenshots
  // are the other. visibility is in the transition so a leaving control neither clicks nor reads.
  test("the paperclip and the mic crossfade rather than display-swap", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    await expect(page.getByRole("button", { name: "Speak instead of typing" })).toBeVisible();
    const clip = page.getByRole("button", { name: "Add a photo" });
    const style = await page.evaluate(`(() => {
      const b = [...document.querySelectorAll(".compose .ib")].find((x) => x.querySelector(".i-paperclip"));
      const cs = getComputedStyle(b);
      return { duration: cs.transitionDuration, props: cs.transitionProperty };
    })()`) as { duration: string; props: string };
    expect(style.duration).toBe("0.15s, 0.15s");
    expect(style.props).toContain("opacity");
    // Listening: the paperclip leaves through the fade — visibility hidden, still in the tree.
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(clip).toBeHidden();
    expect(await page.evaluate("document.querySelector('.compose .ib:has(.i-paperclip)').hidden")).toBe(false);
    await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  // calodex_app#4350: Home's composer is built with .cfield from the first paint so resolving the
  // mic never re-parents or re-shapes the field.
  test("Home composer keeps the same shape before and after the mic resolves", async ({ inWebApp: page }) => {
    await voiceOn(page, { hasLoggedMeal: true });
    await page.addInitScript(`
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        static available() { return new Promise((r) => { window.__resolveVoice = r; }); }
        start() {}
        stop() {}
      };`);
    await page.reload();
    await page.evaluate("location.hash = '#/'");
    await expect(page.locator("form.comp .cfield textarea.box")).toBeVisible();
    await expect(page.locator("form.comp .vmic")).toHaveCount(0);
    const before = await page.evaluate(`(() => {
      const cfield = document.querySelector("form.comp .cfield");
      const box = document.querySelector("form.comp .cfield textarea.box");
      window.__cfieldBefore = cfield;
      const fr = cfield.getBoundingClientRect();
      const br = box.getBoundingClientRect();
      return { radius: getComputedStyle(box).borderRadius, fr, br };
    })()`) as { radius: string; fr: { x: number; y: number; width: number; height: number }; br: { x: number; y: number; width: number; height: number } };
    expect(before.radius).toBe("17px");
    await page.evaluate(`window.__resolveVoice("available")`);
    await expect(page.locator("form.comp .cfield .vmic")).toBeVisible();
    const after = await page.evaluate(`(() => {
      const cfield = document.querySelector("form.comp .cfield");
      const box = document.querySelector("form.comp .cfield textarea.box");
      return { sameNode: cfield === window.__cfieldBefore, radius: getComputedStyle(box).borderRadius,
        fr: cfield.getBoundingClientRect(), br: box.getBoundingClientRect() };
    })()`) as { sameNode: boolean; radius: string; fr: { x: number; y: number; width: number; height: number }; br: { x: number; y: number; width: number; height: number } };
    expect(after.sameNode).toBe(true);
    expect(after.radius).toBe("17px");
    expect(after.fr.width).toBeCloseTo(before.fr.width, 0);
    expect(after.fr.height).toBeCloseTo(before.fr.height, 0);
    expect(after.br.width).toBeCloseTo(before.br.width, 0);
    expect(after.br.height).toBeCloseTo(before.br.height, 0);
  });

  // calodex_app#4350 + q4334a: in a multiline composer every side and in-field button (paperclip,
  // ✕, mic, Send, ✓) anchors to the bottom line while the waveform stays at the field's top.
  test("a multiline composer pins paperclip, ✕, mic, Send and ✓ to the bottom and waveform to the top", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(hears("two eggs"));
    await page.reload();
    await expect(page.getByRole("button", { name: "Speak instead of typing" })).toBeVisible();
    const box = page.locator(".cfield textarea.box");
    // Three lines of textarea rows: the composer grows well past its one-line height.
    await box.fill("two eggs and a slice of rye bread with butter\nplus a small yogurt\nand coffee with milk");
    const typed = await page.evaluate(`(() => {
      const q = (s) => document.querySelector(s).getBoundingClientRect();
      const field = q(".compose .cfield"), clip = q(".compose .ib:has(.i-paperclip)");
      const mic = q(".compose .cfield .ib.vmic"), send = q(".compose .cfield .ib.p");
      return { fieldH: field.height, fieldBottom: field.bottom,
        clipBottom: clip.bottom, clipX: clip.x + clip.width / 2, clipY: clip.y + clip.height / 2,
        micBottom: mic.bottom, sendBottom: send.bottom };
    })()`) as { fieldH: number; fieldBottom: number; clipBottom: number; clipX: number; clipY: number; micBottom: number; sendBottom: number };
    expect(typed.fieldH).toBeGreaterThan(60);
    expect(typed.clipBottom).toBeCloseTo(typed.fieldBottom, 0);
    // The 44px tap targets reach 4px past the field, so their 36px discs end on the field's line.
    expect(typed.micBottom).toBeCloseTo(typed.fieldBottom + 4, 0);
    expect(typed.sendBottom).toBeCloseTo(typed.fieldBottom + 4, 0);
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    const listening = await page.evaluate(`(() => {
      const q = (s) => document.querySelector(s).getBoundingClientRect();
      const field = q(".compose .cfield"), x = q(".compose .ib.vmic-x");
      const check = q(".compose .cfield .ib.vmic.p"), wave = q(".compose .cfield .vmic-wave");
      return { fieldTop: field.top, fieldBottom: field.bottom, xBottom: x.bottom,
        xX: x.x + x.width / 2, xY: x.y + x.height / 2,
        checkBottom: check.bottom, waveTop: wave.top };
    })()`) as { fieldTop: number; fieldBottom: number; xBottom: number; xX: number; xY: number; checkBottom: number; waveTop: number };
    expect(listening.xX).toBeCloseTo(typed.clipX, 0);
    expect(listening.xY).toBeCloseTo(typed.clipY, 0);
    expect(listening.xBottom).toBeCloseTo(listening.fieldBottom + 4, 0);
    expect(listening.checkBottom).toBeCloseTo(listening.fieldBottom + 4, 0);
    expect(listening.waveTop - listening.fieldTop).toBeCloseTo(12, 0);
    // Home's multiline composer uses the same rule: mic, Send, ✕ and ✓ anchor to the bottom, waveform to the top.
    await page.getByRole("button", { name: "Cancel" }).click();
    await logMeal(page);
    await page.goto("/#/");
    const hBox = page.locator("form.comp .cfield textarea.box");
    await expect(page.getByRole("button", { name: "Speak instead of typing" })).toBeVisible();
    await hBox.fill("two eggs and a slice of rye bread with butter\nplus a small yogurt\nand coffee with milk");
    const hTyped = await page.evaluate(`(() => {
      const q = (s) => document.querySelector(s).getBoundingClientRect();
      const field = q("form.comp .cfield");
      const mic = q("form.comp .cfield .ib.vmic"), send = q("form.comp .cfield .ib.p");
      return { fieldH: field.height, fieldBottom: field.bottom, micBottom: mic.bottom, sendBottom: send.bottom };
    })()`) as { fieldH: number; fieldBottom: number; micBottom: number; sendBottom: number };
    expect(hTyped.fieldH).toBeGreaterThan(60);
    expect(hTyped.micBottom).toBeCloseTo(hTyped.fieldBottom, 0);
    expect(hTyped.sendBottom).toBeCloseTo(hTyped.fieldBottom, 0);
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    const hList = await page.evaluate(`(() => {
      const q = (s) => document.querySelector(s).getBoundingClientRect();
      const field = q("form.comp .cfield"), x = q("form.comp .ib.vmic-x");
      const check = q("form.comp .cfield .ib.vmic.p"), wave = q("form.comp .cfield .vmic-wave");
      return { fieldTop: field.top, fieldBottom: field.bottom, xBottom: x.bottom, checkBottom: check.bottom, waveTop: wave.top };
    })()`) as { fieldTop: number; fieldBottom: number; xBottom: number; checkBottom: number; waveTop: number };
    expect(hList.xBottom).toBeCloseTo(hList.fieldBottom, 0);
    expect(hList.checkBottom).toBeCloseTo(hList.fieldBottom, 0);
    expect(hList.waveTop - hList.fieldTop).toBeCloseTo(12, 0);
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
