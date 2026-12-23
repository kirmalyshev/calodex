// The web application's meal detail — `#/meal/:id` (Register P's W6, #93).
//
// The board is master-detail: the day's meals stay in a column on the left while the card on the
// right carries the photo, the kcal, the three macro tiles, the ingredients with their own kcal,
// the computed score row, the verdict dots and the one fix — "Correct this meal", which opens the
// conversation. The "…" menu holds Edit, Re-read the photo, Move to yesterday and Delete, which
// asks first. A deleted, moved-away or FOREIGN id reads as gone, never as somebody else's meal.

import { execSync } from "node:child_process";
import type { Page } from "@playwright/test";
import type { DayResponse } from "@eait/shared/contract";
import { expect, logMeal, onboardFast, sessionToken, signIn, test } from "./fixtures.ts";

// The review shots (#93's gate). `test-results/` is gitignored; the names carry the sha instead
// of the files living in the tree — and they wait out the boards' rise delays so a card is not
// caught mid-fade.
const SHA = execSync("git rev-parse --short HEAD").toString().trim();
const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `test-results/shots/w6-${SHA}-${name}.png`, fullPage: true });
};

/** Today's day, fetched under this page's session. */
async function day(page: Page, date = ""): Promise<DayResponse> {
  const res = await page.request.get(`/v1/diary/day${date ? `?date=${date}` : ""}`, {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as DayResponse;
}

/** One photo meal on the page's account, opened at its detail. */
async function openMeal(page: Page): Promise<{ id: string; date: string }> {
  await logMeal(page);
  const d = await day(page);
  const id = d.meals[0]!.id;
  await page.goto(`/#/meal/${id}`);
  await expect(page.locator(".hsr")).toBeVisible();
  return { id, date: d.date };
}

test("the meal opens: photo, kcal, macro tiles, ingredients, verdicts, score", async ({ inWebApp: page }) => {
  const { id } = await openMeal(page);
  // The day's row stays in view on the left; the detail carries the figures and the one fix.
  await expect(page.locator(".meal").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Correct this meal" })).toBeVisible();
  // The health score row is drawn from the server's MealRecord.healthScore, never computed here.
  const record = (await day(page)).meals.find((m) => m.id === id)!;
  await expect(page.locator(".hsr")).toContainText(`${record.healthScore!.score}/10`);
  // The verdict dots are the server's `verdictLabels`, read back off the API's day — words AND
  // tone, never recomputed on the page (#152).
  const labels = record.verdictLabels ?? [];
  const dots = page.locator(".msheet .vs .v");
  await expect(dots).toHaveCount(labels.length);
  for (const [i, v] of labels.entries()) {
    await expect(dots.nth(i)).toHaveText(v.label);
    await expect(dots.nth(i)).toHaveClass(new RegExp(`\\bv ${v.tone}\\b`));
  }
  // The macro tiles name their macros; the ingredient rows carry grams and their own kcal.
  await expect(page.locator(".mcards .mcard")).toHaveCount(3);
  await expect(page.locator(".ing").first()).toBeVisible();
  await expect(page.locator(".ing").first()).toContainText("g");
  await expect(page.locator(".ing b").first()).toBeVisible();
  await shot(page, "detail");
});


test("portions: the stepper writes the count, and the switch rescales kcal, macros and grams", async ({ inWebApp: page }) => {
  await logMeal(page);
  const token = await sessionToken(page);
  const first = (await day(page)).meals[0]!;
  const write = await page.request.patch(`/v1/meals/${first.id}`, {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    data: { portions: 4 },
  });
  expect(write.status()).toBe(200);
  const meal = (await day(page)).meals.find((m) => m.id === first.id)!;
  await page.goto(`/#/meal/${meal.id}`);
  await expect(page.locator(".hsr")).toBeVisible();

  const stepper = page.locator(".portionsrow");
  await expect(stepper).toContainText("Recipe makes");
  await expect(stepper).toContainText("4 portions");
  await expect(page.locator(".msheet .kfig .num")).toHaveText(String(Math.round(meal.kcal)));
  await expect(page.getByRole("tab", { name: "1 of 4" })).toHaveClass("on");

  const grams = meal.items.reduce((sum, item) => sum + item.grams, 0);
  await page.getByRole("tab", { name: "Whole recipe" }).click();
  await expect(page.locator(".msheet .kfig")).toContainText("whole recipe · 4 portions");
  await expect(page.locator(".msheet .kfig .num")).toHaveText(String(Math.round(meal.kcal * 4)));
  await expect(page.locator(".mcards")).toContainText(`${Math.round(meal.protein_g * 4)}g`);
  await expect(page.locator(".ing").first()).toContainText(`${Math.round(meal.items[0]!.grams * 4)}g`);

  await page.getByRole("tab", { name: "Per 100 g" }).click();
  await expect(page.locator(".msheet .kfig")).toContainText("kcal · per 100 g");
  await expect(page.locator(".msheet .kfig .num")).toHaveText(String(Math.round(meal.kcal * 100 / grams)));
  await expect(page.locator(".mcards")).toContainText(`${Math.round(meal.protein_g * 100 / grams)}g`);

  // Share follows the same display basis: the card request carries it, and the text line is the
  // density the switch is showing rather than the stored portion.
  await page.locator(".mdetail .ib").last().click();
  await page.locator(".mpopup").getByText("Share", { exact: true }).click();
  const shareDialog = page.getByRole("dialog", { name: "Share card" });
  const per100Card = page.waitForResponse((r) => r.url().includes(`/v1/meals/${meal.id}/card?format=post&basis=per100g`) && r.ok());
  await shareDialog.getByRole("button", { name: "Post 4:5" }).click();
  await per100Card;
  await shareDialog.getByRole("button", { name: "Text" }).click();
  await expect(shareDialog.locator(".msharetext")).toContainText(`${Math.round(meal.kcal * 100 / grams)}kcal`);
  await expect(shareDialog.locator(".msharetext")).toContainText("per 100 g");
  await shareDialog.locator(".mshareclose").click();

  // The only write is the stepper, queued as the ordinary meal update the server then rescales.
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/meals/update/queue"));
  await page.locator(".portionsctl button").last().click();
  expect((await sent).postDataJSON()).toMatchObject({ kind: "ingredients", mealId: meal.id, edit: { portions: 5 } });
});

test("the score row opens the breakdown, and Done closes it", async ({ inWebApp: page }) => {
  await openMeal(page);
  await page.locator(".hsr").click();
  // The overlay names every part: the start, the five nutrients, each with its points.
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // The score's name since #337 — "Meal score" on a meal; "Day score" is the day's.
  await expect(dialog.getByText("Meal score", { exact: true })).toBeVisible();
  await expect(dialog.locator(".hsp")).toHaveCount(6);
  await shot(page, "score");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Correct opens the meal's fix panel — the Cal-AI sheet, not a chat (#188)", async ({ inWebApp: page }) => {
  const { id } = await openMeal(page);
  // `?fix` is the deep link the OTHER surfaces take into this panel: going straight to it opens
  // the same dialog over the detail.
  await page.getByRole("link", { name: "Correct this meal" }).click();
  const dialog = page.getByRole("dialog", { name: "Correct this meal" });
  await expect(dialog).toBeVisible();
  // The param is consumed once and stripped — a redraw must not reopen a panel already closed.
  await expect(page).toHaveURL(new RegExp(`#\\/meal\\/${id}\\?d=`));
  await shot(page, "fix");

  // Update queues the sentence as a correction job (ieat-app#1347) and the panel closes on the
  // recomputed detail (no change line, ieat-app#1374).
  const field = dialog.locator(".fixfield");
  await expect(field).toHaveAttribute("placeholder", "Say what was wrong");
  const update = dialog.getByRole("button", { name: "Update" });
  await expect(update).toBeDisabled();
  await field.fill("half that");
  await expect(update).toBeEnabled();
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/meals/update/queue"));
  await update.click();
  expect((await sent).postDataJSON()).toMatchObject({ kind: "note", mealId: id, text: "half that" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the menu: re-read recomputes in place, and delete asks first", async ({ inWebApp: page }) => {
  const { id } = await openMeal(page);
  await page.locator(".mdetail .ib").last().click();
  const menu = page.locator(".mpopup");
  await shot(page, "menu");
  await expect(menu.getByText("Correct")).toBeVisible();
  await expect(menu.getByText("Share", { exact: true })).toBeVisible();
  await expect(menu.getByText("Re-read the photo")).toBeVisible();
  await expect(menu.getByText("Move to yesterday")).toBeVisible();
  await expect(menu.getByText("Delete this meal")).toBeVisible();

  // Re-read queues the analyzer's second look as a job (ieat-app#1347) and the meal is redrawn when it lands.
  const reread = page.waitForResponse((r) => r.url().endsWith("/v1/meals/update/queue") && r.status() === 202);
  await menu.getByText("Re-read the photo").click();
  const jobId = (await reread).request().postDataJSON().clientId as string;
  await expect.poll(async () => {
    const job = await page.request.get(`/v1/meals/photo/queue/${jobId}`, { headers: { authorization: `Bearer ${await sessionToken(page)}` } });
    return ((await job.json()) as { kind: string }).kind;
  }).toBe("settled");
  await expect(page.locator(".hsr")).toBeVisible();
  // The redrawn figures ARE the stored meal's — the kcal it re-measured and the verdicts it
  // recomputed, not the card's old numbers (#152).
  const updated = (await day(page)).meals.find((m) => m.id === id)!;
  await expect(page.locator(".msheet .kfig .num")).toHaveText(
    new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0, useGrouping: false }).format(updated.kcal),
  );
  const relabelled = updated.verdictLabels ?? [];
  const dots = page.locator(".msheet .vs .v");
  await expect(dots).toHaveCount(relabelled.length);
  for (const [i, v] of relabelled.entries()) {
    await expect(dots.nth(i)).toHaveText(v.label);
    await expect(dots.nth(i)).toHaveClass(new RegExp(`\\bv ${v.tone}\\b`));
  }

  // Delete asks first; cancelling keeps the meal.
  await page.locator(".mdetail .ib").last().click();
  await page.locator(".mpopup").getByText("Delete this meal").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await shot(page, "delete");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".hsr")).toBeVisible();

  // Confirming deletes it and closes to the diary (ieat-app#1226), and the row is off the day.
  await page.locator(".mdetail .ib").last().click();
  await page.locator(".mpopup").getByText("Delete this meal").click();
  await dialog.getByRole("button", { name: "Delete this meal" }).click();
  await expect(page).toHaveURL(/#\/$/);
  expect((await day(page)).meals).toHaveLength(0);
});

test("Move to yesterday puts the meal on yesterday's diary", async ({ inWebApp: page }) => {
  const { id, date } = await openMeal(page);
  await page.locator(".mdetail .ib").last().click();
  // "Move to yesterday" is the re-date route — unbilled, {dayOffset: 1}, the row moved (#150).
  const moved = page.waitForResponse((r) => r.url().endsWith(`/v1/meals/${id}/redate`) && r.request().method() === "POST" && r.ok());
  await page.locator(".mpopup").getByText("Move to yesterday").click();
  const result = (await (await moved).json()) as { kind: string; date?: string };
  expect(result.kind).toBe("redated");
  const yesterday = result.date!;
  expect(yesterday).not.toBe(date);
  // The detail follows the meal onto yesterday, and today's list no longer holds the row.
  await expect(page).toHaveURL(new RegExp(`#\\/meal\\/${id}\\?d=${yesterday}`));
  await expect(page.locator(".hsr")).toBeVisible();
  expect((await day(page, yesterday)).meals.map((m) => m.id)).toContain(id);
  expect((await day(page)).meals).toHaveLength(0);
});

test("another user's meal id resolves to the gone state, never to their meal", async ({ inWebApp: page, browser }) => {
  // A second account logs a meal; this page asks for its id.
  const other = await browser.newContext();
  try {
    const page2 = await other.newPage();
    await signIn(page2, `pw-foreign-${Date.now()}`);
    await onboardFast(page2);
    await logMeal(page2);
    const foreignId = (await day(page2)).meals[0]!.id;
    await page.goto(`/#/meal/${foreignId}`);
    await expect(page.locator(".mgone")).toBeVisible();
    await expect(page.locator(".hsr")).toHaveCount(0);
    await shot(page, "gone");
  } finally {
    await other.close();
  }
});

test("an id that was never a meal reads gone the same way", async ({ inWebApp: page }) => {
  await logMeal(page);
  await page.goto(`/#/meal/${crypto.randomUUID()}`);
  await expect(page.locator(".mgone")).toBeVisible();
});

test("reduced motion: the detail is at its end state with nothing running", async ({ inWebApp: page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openMeal(page);
  await expect(page.locator(".mcards .mcard")).toHaveCount(3);
  expect(await page.evaluate<number>("document.getAnimations().length")).toBe(0);
  // And the drawn elements sit AT that end state — getAnimations() == 0 alone can't tell an
  // opacity:0 that never ran from a card that is up (#152).
  const states = await page.evaluate<string[]>(`[...document.querySelectorAll(".mdetail .card, .mdetail .hero, .mdetail .rise, .mdetail .co")]
    .map((e) => getComputedStyle(e).opacity + ":" + getComputedStyle(e).transform)`);
  expect(states.length).toBeGreaterThan(0);
  for (const s of states) expect(s).toBe("1:none");
});

test("⋯ → Share hands one line (dish + kcal + macros + own /r/ link) to navigator.share, else clipboard", async ({ inWebApp: page }) => {
  await openMeal(page);
  const token = await sessionToken(page);
  const meRes = await page.request.get("/v1/profile", { headers: { authorization: `Bearer ${token}` } });
  expect(meRes.status()).toBe(200);
  const me = (await meRes.json()) as { referral: { link: string } };
  expect(me.referral.link).toMatch(/\/r\/[A-HJ-NP-Z2-9]{6}$/);

  const meal = (await day(page)).meals[0]!;
  await page.locator(".mdetail .ib").last().click();
  const menu = page.locator(".mpopup");
  await expect(menu).toBeVisible();
  const labels = await menu.locator(".mi").allTextContents();
  expect(labels.slice(0, 2)).toEqual(["Correct", "Share"]);
  expect(labels).not.toContain("Share card");

  // Path 1: browser has navigator.share — hands the single line there.
  await page.evaluate(() => {
    const shared: string[] = [];
    (globalThis as unknown as { __shared: string[] }).__shared = shared;
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: { text?: string }) => { shared.push(data.text ?? ""); },
    });
  });
  await menu.getByText("Share", { exact: true }).click();
  let shareDialog = page.locator(".msharecard");
  await shareDialog.getByRole("button", { name: "Text" }).click();
  await shareDialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __shared: string[] }).__shared.length)).toBe(1);
  const [sharedLine] = await page.evaluate(() => (globalThis as unknown as { __shared: string[] }).__shared);
  expect(sharedLine).toContain(`— ${Math.round(meal.kcal)}kcal · P ${Math.round(meal.protein_g)} · F ${Math.round(meal.fat_g)} · C ${Math.round(meal.carbs_g)} · ${me.referral.link}`);
  expect(sharedLine).not.toContain("\n");
  expect(sharedLine).not.toMatch(/health score|on plan|high for one meal/i);

  // Path 2: no navigator.share — falls back to clipboard and shows the Copied toast.
  await page.evaluate(() => {
    const copied: string[] = [];
    (globalThis as unknown as { __copied: string[] }).__copied = copied;
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { copied.push(text); } },
    });
  });
  await page.locator(".mdetail .ib").last().click();
  await menu.getByText("Share", { exact: true }).click();
  shareDialog = page.locator(".msharecard");
  await shareDialog.getByRole("button", { name: "Text" }).click();
  await shareDialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.locator(".toast")).toHaveText("Copied");
  const copied = await page.evaluate(() => (globalThis as unknown as { __copied: string[] }).__copied);
  expect(copied).toEqual([sharedLine]);
});


test("⋯ → Share is text-only in a locale the renderer cannot shape (ieat-app#3884)", async ({ inWebApp: page }) => {
  const token = await sessionToken(page);
  const setLang = async (lang: string): Promise<void> => {
    const res = await page.request.patch("/v1/profile", {
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      data: { lang },
    });
    expect(res.status()).toBe(200);
  };
  const shareModes = async (): Promise<{ modes: number; nameSwitch: number }> => {
    await page.locator(".mdetail .ib").last().click();
    await page.locator(".mpopup .mi").first().waitFor();
    await page.locator(".mpopup .mi").nth(1).click();
    const dialog = page.locator(".msharecard");
    await expect(dialog).toBeVisible();
    const out = { modes: await dialog.locator(".mshareseg button").count(), nameSwitch: await dialog.locator(".msharename").count() };
    await dialog.locator(".mshareclose").click();
    return out;
  };

  await openMeal(page);
  await setLang("hi");
  await page.reload();
  await expect(page.locator(".hsr")).toBeVisible();
  expect(await shareModes()).toEqual({ modes: 1, nameSwitch: 0 });

  await setLang("ja");
  await page.reload();
  await expect(page.locator(".hsr")).toBeVisible();
  expect(await shareModes()).toEqual({ modes: 3, nameSwitch: 3 });
});


test("a stale Story render failure cannot close the Post preview the user switched to", async ({ inWebApp: page }) => {
  const meal = await openMeal(page);
  await page.route(
    (url) => url.pathname.endsWith(`/v1/meals/${meal.id}/card`) && url.searchParams.get("format") === "story",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.abort();
    },
  );
  await page.route(
    (url) => url.pathname.endsWith(`/v1/meals/${meal.id}/card`) && url.searchParams.get("format") === "post",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      await route.continue();
    },
  );
  await page.locator(".mdetail .ib").last().click();
  await page.locator(".mpopup").getByText("Share", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Share card" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Post 4:5" }).dispatchEvent("click");
  const img = dialog.locator("img.mshareimg");
  await expect.poll(() => img.evaluate((node) => (node as unknown as { naturalHeight: number }).naturalHeight)).toBe(1350);
  await page.waitForTimeout(450);
  await expect(img).toBeVisible();
  await expect(dialog.locator(".msharetext")).toBeHidden();
  await expect.poll(() => img.evaluate((node) => (node as unknown as { naturalHeight: number }).naturalHeight)).toBe(1350);
});

test("⋯ → Share card previews the server's Story/Post PNGs and shares the file with the text line", async ({ inWebApp: page }) => {
  await openMeal(page);
  const meal = (await day(page)).meals[0]!;
  await page.locator(".mdetail .ib").last().click();
  await page.locator(".mpopup").getByText("Share", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Share card" });
  await expect(dialog).toBeVisible();
  const img = dialog.locator("img.mshareimg");
  await expect.poll(() => img.evaluate((node) => (node as unknown as { naturalWidth: number }).naturalWidth)).toBe(1080);
  await expect.poll(() => img.evaluate((node) => (node as unknown as { naturalHeight: number }).naturalHeight)).toBe(1920);
  expect((await img.boundingBox())!.width).toBeCloseTo(176, 0);
  expect(await page.evaluate(() => localStorage.getItem("eait.meal-card-name"))).toBeNull();

  // Calories off takes the figure out of the caption too, and back on restores it (calodex#1075).
  const caption = dialog.locator(".msharetext");
  await expect(caption).toContainText("kcal");
  await dialog.getByRole("switch", { name: "Calories" }).click();
  await expect(caption).not.toContainText("kcal");
  await dialog.getByRole("switch", { name: "Calories" }).click();
  await expect(caption).toContainText("kcal");

  const namedResponse = page.waitForResponse((r) => r.url().includes(`/v1/meals/${meal.id}/card?format=story&name=1`) && r.ok());
  await dialog.getByRole("switch", { name: "Show meal name" }).click();
  await namedResponse;
  expect(await page.evaluate(() => localStorage.getItem("eait.meal-card-name"))).toBe("1");

  const postResponse = page.waitForResponse((r) => r.url().includes(`/v1/meals/${meal.id}/card?format=post`) && r.ok());
  await dialog.getByRole("button", { name: "Post 4:5" }).click();
  await postResponse;
  await expect.poll(() => img.evaluate((node) => (node as unknown as { naturalHeight: number }).naturalHeight)).toBe(1350);

  await dialog.getByRole("button", { name: "Text" }).click();
  await expect(img).toBeHidden();
  await expect(dialog.locator(".msharetext")).toContainText(`${Math.round(meal.kcal)}kcal · P ${Math.round(meal.protein_g)}`);

  await dialog.getByRole("button", { name: "Story 9:16" }).click();
  await page.evaluate(() => {
    const shared: unknown[] = [];
    (globalThis as unknown as { __cardShares: unknown[] }).__cardShares = shared;
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: unknown) => { shared.push(data); },
    });
  });
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __cardShares: unknown[] }).__cardShares.length)).toBe(1);
  const shared = await page.evaluate(() => {
    const [data] = (globalThis as unknown as { __cardShares: { files: File[]; text: string }[] }).__cardShares;
    if (!data) return null;
    return { name: data.files[0]!.name, type: data.files[0]!.type, size: data.files[0]!.size, text: data.text };
  });
  expect(shared!).toMatchObject({ name: "calodex-meal-story.png", type: "image/png" });
  expect(shared!.size).toBeGreaterThan(1_000);
  expect(shared!.text).toContain(`${Math.round(meal.kcal)}kcal`);
  await expect(dialog).toHaveCount(0);
});



test("a macro word too long for its tile stays one line, shrunk like the iPhone's (#1254)", async ({ inWebApp: page }) => {
  // German's "Kohlenhydrate" used to wrap mid-word under hyphens:auto, pushing that tile's ring
  // below its neighbours'. The label is now one line shrunk to fit (to 0.6, the iPhone's floor),
  // so every ring stands at one height — checked in the languages whose words overflow a tile.
  await page.setViewportSize({ width: 390, height: 844 });
  await logMeal(page);
  const token = await sessionToken(page);
  const { id } = (await day(page)).meals[0]!;
  const sizes: Record<string, number> = {};
  for (const lang of ["de", "no", "el", "pl", "sl"]) {
    const patch = await page.request.patch("/v1/profile", {
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      data: { lang },
    });
    expect(patch.status()).toBe(200);
    await page.reload(); // the profile is read at boot — a hash change would keep the old lang
    await page.goto(`/#/meal/${id}`);
    const tiles = page.locator(".mcards .mcard");
    await expect(tiles).toHaveCount(3);
    await page.evaluate("document.fonts.ready");
    // Strings, because this file is typechecked without the DOM (app-a11y.pw.ts's convention).
    // The word is measured by a RANGE over its text — the element's own box was the stretched
    // card width in the first version, whose rect stayed inside the card wherever the word was
    // painted. The word must be one line, inside the card's padding, and centred on its figure
    // and ring: a word shrinking about the wrong origin still fits but drifts off centre.
    const bad = await page.evaluate<string>(`(() => {
      const g = globalThis.getComputedStyle;
      const out = [];
      for (const e of document.querySelectorAll(".mcards .mcard")) {
        const small = e.querySelector("small");
        const word = document.createRange();
        word.selectNodeContents(small);
        const r = word.getBoundingClientRect();
        const card = e.getBoundingClientRect();
        const pad = parseFloat(g(e).paddingLeft);
        const lh = parseFloat(g(small).lineHeight);
        if (r.height > lh * 1.3 || r.left < card.left + pad - 1 || r.right > card.right - pad + 1) { out.push("wrapped-or-spilled"); continue; }
        const cx = r.left + r.width / 2;
        for (const s of ["b", ".mring"]) {
          const t = e.querySelector(s).getBoundingClientRect();
          if (Math.abs(t.left + t.width / 2 - cx) > 1) out.push("off-centre:" + s);
        }
      }
      return out.join(",");
    })()`);
    expect(bad, `${lang}: ${bad}`).toBe("");
    // the rings stand at one height — the wrapped label is what pushed them apart
    const tops = await page.evaluate<number[]>(`[...document.querySelectorAll(".mcards .mcard .mring")]
      .map((e) => Math.round(e.getBoundingClientRect().y))`);
    expect(new Set(tops).size, `${lang}: the rings are not at one height`).toBe(1);
    sizes[lang] = Math.min(...await page.evaluate<number[]>(`[...document.querySelectorAll(".mcards .mcard small")]
      .map((e) => { const m = globalThis.getComputedStyle(e).transform.match(/matrix\\(([-0-9.]+)/); return m ? parseFloat(m[1]) : 1; })`));
  }
  // At least one language's word overflows a tile at full size — the shrink ran, not just nowrap.
  expect(Math.min(...Object.values(sizes))).toBeLessThan(1);
  expect(sizes.de!).toBeLessThan(1); // Kohlenhydrate, the word this was filed on
  expect(sizes.de!).toBeGreaterThanOrEqual(0.6); // the iPhone's floor
});

test("the wide view's macro cards are at least the phone's width (#1273)", async ({ inWebApp: page }) => {
  test.setTimeout(120000);
  // The two-column view starts at 961 px. Its `1fr 1fr` split once gave each card ~88 px —
  // narrower than the ~98 the phone gets at 390 — so the word shrank to ~0.7. The sheet now takes
  // ~60% of the column from 1101 up (the split's tightest width) and stacks below it, where the
  // photo crops to 280 px so the tiles stay above the fold. No card may fall under the width the
  // phone measures, and nothing in the card may run past its edge.
  await page.setViewportSize({ width: 390, height: 844 });
  await logMeal(page);
  const token = await sessionToken(page);
  const { id } = (await day(page)).meals[0]!;
  const cardWidth = `Math.min(...[...document.querySelectorAll(".mcards .mcard")].map((e) => e.getBoundingClientRect().width))`;
  const cards = page.locator(".mcards .mcard");
  await page.goto(`/#/meal/${id}`);
  await expect(cards).toHaveCount(3);
  const phone = await page.evaluate<number>(cardWidth);
  expect(phone).toBeGreaterThan(90); // ~98 — the number the wide view has to match
  for (const lang of ["de", "bg", "sl"]) {
    const patch = await page.request.patch("/v1/profile", {
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      data: { lang },
    });
    expect(patch.status()).toBe(200);
    for (const width of [961, 1100, 1101, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      await page.goto(`/#/meal/${id}`);
      await expect(cards).toHaveCount(3);
      const min = await page.evaluate<number>(cardWidth);
      expect(min, `${lang}@${width}: a card is narrower than the phone's ${phone.toFixed(0)} px`).toBeGreaterThanOrEqual(phone - 1);
      if (width <= 1100) {
        // The stacked band's rules: photo 280 tall at the column's full width (fitHero's inline
        // aspect-ratio once left it a square beside a white field), every tile fully above the
        // fold, and no control clipped by the card's right edge.
        const hero = await page.evaluate<number>(`(() => {
          const r = document.querySelector(".msplit .hero").getBoundingClientRect();
          const w = document.querySelector(".mdet").getBoundingClientRect().width;
          return Math.abs(r.width - w) <= 1 ? r.height : -r.width;
        })()`);
        expect(hero, `${lang}@${width}: photo not the column's width, or taller than its 280 cap`).toBeGreaterThanOrEqual(0);
        expect(hero, `${lang}@${width}: photo taller than its 280 cap`).toBeLessThanOrEqual(281);
        const tilesBottom = await page.evaluate<number>(`Math.max(...[...document.querySelectorAll(".mcards .mcard")].map((e) => e.getBoundingClientRect().bottom))`);
        expect(tilesBottom, `${lang}@${width}: a tile is under the fold`).toBeLessThanOrEqual(900);
        const spilled = await page.evaluate<number>(`(() => {
          const edge = document.querySelector(".mdet").getBoundingClientRect().right;
          return [...document.querySelectorAll(".msheet *")].filter((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.right > edge + 1;
          }).length;
        })()`);
        expect(spilled, `${lang}@${width}: ${spilled} element(s) run past the card's edge`).toBe(0);
      }
    }
  }
});
