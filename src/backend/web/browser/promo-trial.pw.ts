// A trial promo code on /start (calodex#993), end to end in a real browser: redeeming it lands on
// the trial step with the row's own days in place of the global trial, the step's CTA carries the
// code and no plan, and the checkout follows the row's own purchase link with THIS account's id
// filled — whatever `?plan=` says. An expired code falls back to the plain link.
//
// The suite's three shared servers sell nothing, so this spec runs against a fourth the config
// starts with a paywall configured (`promoServer` there); the code row itself is seeded through
// the demo-only `/demo/promo-code` hook, exactly where the operator's insert would put it. The
// account is a device account written through the real API — the session cookie IS a session
// token (`fixtures.ts` says why) — because sign-in is not the thing under test here.

import { iconSvg } from "@eait/shared/ui/icons";
import { expect, test } from "./fixtures.ts";

const SERVER = process.env.EAIT_PROMO_E2E_SERVER;
if (!SERVER) throw new Error("EAIT_PROMO_E2E_SERVER is not set — playwright.config.ts exports it");

test.use({ locale: "en-GB" });

/** A device account with onboarding behind it, written through the real API. Returns token and user id. */
async function account(page: import("@playwright/test").Page): Promise<{ token: string; userId: string }> {
  const auth = await page.request.post(`${SERVER}/v1/auth/device`, {
    data: { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" },
  });
  expect(auth.status()).toBe(200);
  const { token } = await auth.json() as { token: string };
  const patched = await page.request.patch(`${SERVER}/v1/profile`, {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    data: {
      goal: "lose", sex: "male", birth_year: 1988, height_cm: 182, weight_kg: 98,
      target_weight_kg: 92, activity: "some", pace: "steady", country: "de",
      restrictions: [], complete_onboarding: true,
    },
  });
  expect(patched.status()).toBe(200);
  const me = await (await page.request.get(`${SERVER}/v1/profile`, { headers: { authorization: `Bearer ${token}` } })).json();
  return { token, userId: String(me.profile.user_id) };
}

/** The trial row, seeded where the operator's insert would put it. */
async function seedTrial(page: import("@playwright/test").Page, over: Record<string, unknown> = {}): Promise<void> {
  const res = await page.request.post(`${SERVER}/demo/promo-code`, {
    data: { code: "VAS3K", kind: "trial", days: 90, checkoutUrl: "https://pay.example/trial/{userId}", ...over },
  });
  expect(res.status()).toBe(200);
}

test("redeeming a trial code lands on the trial step with its own days, and checkout follows the row's link", async ({ page }) => {
  const { token, userId } = await account(page);
  await seedTrial(page);
  await page.context().addCookies([{ name: "eait_web", value: token, url: SERVER! }]);

  await page.goto(`${SERVER}/start/redeem`);
  await page.locator("#code").fill("vas3k");
  await page.getByRole("button", { name: "Redeem", exact: true }).click();

  // Straight onto B, carrying nothing but the code — and the row's 90 days in place of the plan's 7.
  await expect(page).toHaveURL(/\/start\/offer\?code=VAS3K/);
  await expect(page.getByText("Day 90")).toBeVisible();
  await expect(page.getByText("Day 89")).toBeVisible();
  // No monthly toggle: the link is yearly-only, so the step sells one thing.
  await expect(page.locator('input[value="monthly"]')).toHaveCount(0);

  const cta = page.locator("a.button.primary").first();
  await expect(cta).toHaveAttribute("href", "/start/checkout?code=VAS3K");

  // The checkout answers the row's own purchase link, with THIS account's id filled, whatever plan says.
  for (const suffix of ["", "&plan=monthly"]) {
    const res = await page.request.get(`${SERVER}/start/checkout?code=VAS3K${suffix}`, {
      maxRedirects: 0, headers: { cookie: `eait_web=${token}` },
    });
    expect(res.status()).toBe(303);
    expect(res.headers()["location"]).toBe(`https://pay.example/trial/${userId}`);
  }
});

test("an expired trial code falls back to the plain link and draws no trial step", async ({ page }) => {
  const { token, userId } = await account(page);
  await seedTrial(page, { code: "OLDTRIAL", expiresAt: "2020-01-01T00:00:00.000Z" });
  const res = await page.request.get(`${SERVER}/start/checkout?code=OLDTRIAL`, {
    maxRedirects: 0, headers: { cookie: `eait_web=${token}` },
  });
  expect(res.status()).toBe(303);
  expect(res.headers()["location"]).toBe(`https://pay.example/y/${userId}`);

  await page.context().addCookies([{ name: "eait_web", value: token, url: SERVER! }]);
  await page.goto(`${SERVER}/start/offer?code=OLDTRIAL`);
  await expect(page.getByText("Day 90")).toHaveCount(0);
});

// calodex_app#5880, boards pay-cal-b and `#/pay`: the same icons, the timeline in the middle of the
// free height and the CTA block at the bottom of the screen.
for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`the trial step draws its icons and keeps the button at the bottom at ${width} (#5880)`, async ({ page }) => {
    const { token } = await account(page);
    await page.context().addCookies([{ name: "eait_web", value: token, url: SERVER! }]);
    await page.setViewportSize({ width, height });
    const res = await page.goto(`${SERVER}/start/offer?step=try`);
    const markup = await res!.text();
    const drawn = ["check", "clock", "card"].map((name) => markup.indexOf(`<i class="td">${iconSvg(name as "check", { size: 18 })}</i>`));
    expect(drawn.every((at) => at >= 0), `timeline icons ${drawn}`).toBe(true);
    expect(drawn).toEqual([...drawn].sort((a, b) => a - b));
    expect(markup).toContain(`<p class="nopay">${iconSvg("check", { size: 16 })}`);
    for (const icon of await page.locator(".offer .tl .td svg, .offer .nopay svg").all()) await expect(icon).toBeVisible();

    // The cookie banner reserves the screen's foot while it is up; measure the step without it.
    await page.getByRole("button", { name: "Decline", exact: true }).click();
    await page.goto(`${SERVER}/start/offer?step=try`);
    await expect(page.locator("body")).not.toHaveClass(/cbn-on/);

    // `#/pay`'s sheet: a phone-width column of 430px, centred, and its `d28` title.
    const column = (await page.locator("main").boundingBox())!;
    expect(column.width).toBe(Math.min(width, 430));
    expect(column.x).toBe((width - column.width) / 2);
    await expect(page.locator(".offer h1")).toHaveCSS("font-size", "28px");
    await expect(page.locator(".offer h1")).toHaveCSS("font-weight", "600");

    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const [title, list, nopay, fine] = [await box(".offer h1"), await box(".offer .tl"), await box(".offer .nopay"), await box(".offer .fine")];
    const foot = height - (fine.y + fine.height);
    expect(foot).toBeGreaterThanOrEqual(0);
    expect(foot).toBeLessThanOrEqual(24);
    const above = list.y - (title.y + title.height);
    const below = nopay.y - (list.y + list.height);
    expect(Math.abs(above - below), `${above} above, ${below} below`).toBeLessThanOrEqual(24);
  });
}
