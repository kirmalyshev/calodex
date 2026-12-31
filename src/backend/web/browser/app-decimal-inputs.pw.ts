// calodex_app#5859: the web's four typed decimal surfaces in a real browser, at phone width.
// Each matrix row types one decimal mark in a point-mark language and a comma-mark one: the field
// shows the reader's own mark immediately, and the request that leaves the browser carries the
// same number either way. 390 px is deliberate — this is the phone-width web layout.
import type { Page, Request } from "@playwright/test";
import { expect, sessionToken, test } from "./fixtures.ts";

const CASES = [
  { lang: "en", typed: "65.5", shown: "65.5" },
  { lang: "en", typed: "65,5", shown: "65.5" },
  { lang: "ru", typed: "65.5", shown: "65,5" },
  { lang: "ru", typed: "65,5", shown: "65,5" },
] as const;

const setLang = async (page: Page, lang: "en" | "ru"): Promise<void> => {
  const res = await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}`, "content-type": "application/json" },
    data: { lang },
  });
  expect(res.status()).toBe(200);
};

const bodies = (page: Page, match: RegExp): Record<string, unknown>[] => {
  const out: Record<string, unknown>[] = [];
  page.on("request", (r: Request) => {
    if (r.method() !== "PATCH" && r.method() !== "POST") return;
    if (!match.test(r.url())) return;
    try { out.push(r.postDataJSON() as Record<string, unknown>); } catch { /* not JSON: not this spec's call */ }
  });
  return out;
};

const savePanel = async (page: Page): Promise<void> => {
  const panel = page.locator(".scrim").last();
  await panel.locator("button.cta.p").click();
  await expect(panel).toHaveCount(0);
};

for (const c of CASES) {
  test(`${c.lang} typed as ${c.typed} reads ${c.shown} on all four decimal surfaces at 390px`, async ({ inWebApp: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setLang(page, c.lang);
    // `lang` is bound when the application boots; a hash move inside the already-open English
    // application does not re-read it.
    await page.reload();

    // 1 · Profile › Target weight — the PATCH carries the parsed number, never the typed text.
    const profilePatches = bodies(page, /\/v1\/profile(?:$|\?)/);
    await page.goto("/#/you");
    await page.locator("button.elink").first().click();
    const editor = page.locator(".scrim").last();
    const targetBox = editor.locator(".pedit").nth(1);
    await targetBox.locator("button.prow").click();
    const target = targetBox.locator("input");
    await target.fill(c.typed);
    await expect(target).toHaveValue(c.shown);
    await savePanel(page);
    expect(profilePatches.at(-1)?.target_weight_kg).toBe(65.5);

    // 2 · Progress › Log weight — the same typed figure becomes weight_kg.
    await page.goto("/#/progress");
    await expect(page.locator(".prog .plink").first()).toBeVisible();
    await page.locator(".prog .plink").first().click();
    const weightPanel = page.locator(".scrim").last();
    const weight = weightPanel.locator("input.wbig");
    await weight.fill(c.typed);
    await expect(weight).toHaveValue(c.shown);
    await savePanel(page);
    expect(profilePatches.at(-1)?.weight_kg).toBe(65.5);

    // 3 · Progress › Weigh-ins — a manual row's inline edit PATCHes the same number.
    const weightEdits = bodies(page, /\/v1\/weights\/\d{4}-\d{2}-\d{2}(?:$|\?)/);
    await page.goto("/#/progress/weigh-ins");
    await expect(page.locator("button.wihk").first()).toBeVisible();
    await page.locator("button.wihk").first().click();
    const edit = page.locator("input.wihi");
    await edit.fill(c.typed);
    await expect(edit).toHaveValue(c.shown);
    await edit.press("Enter");
    await expect.poll(() => weightEdits.length).toBe(1);
    expect(weightEdits[0]?.kg).toBe(65.5);

    // 4 · Chat › + › Numbers — the calorie field follows the same mark and parse.
    const numberPosts = bodies(page, /\/v1\/meals\/numbers(?:$|\?)/);
    await page.goto("/#/chat");
    await page.locator("button.cp-log").click();
    await page.locator(".cp-tile").nth(3).click();
    const sheet = page.locator(".nf");
    await expect(sheet).toBeVisible();
    await sheet.locator(".nf-name").fill("decimal test");
    const calories = sheet.locator(".nf-num").first();
    await calories.fill(c.typed);
    await expect(calories).toHaveValue(c.shown);
    await sheet.locator(".nf-num").nth(1).fill("30");
    await sheet.locator(".nf-num").nth(2).fill("40");
    await sheet.locator(".nf-num").nth(3).fill("20");
    await sheet.locator("button.nf-cta").click();
    await expect.poll(() => numberPosts.length).toBe(1);
    expect(numberPosts[0]?.kcal).toBe(65.5);
    expect(numberPosts[0]?.protein_g).toBe(30);
  });
}

test("ru keeps the caret when a decimal mark is typed in the middle", async ({ inWebApp: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setLang(page, "ru");
  await page.reload();
  await page.goto("/#/progress");
  await expect(page.locator(".prog .plink").first()).toBeVisible();
  await page.locator(".prog .plink").first().click();
  const weight = page.locator(".scrim").last().locator("input.wbig");
  await weight.fill("");
  await weight.pressSequentially("655");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press(".");
  await expect(weight).toHaveValue("65,5");
  await page.keyboard.press("0");
  await expect(weight).toHaveValue("65,05");
});
