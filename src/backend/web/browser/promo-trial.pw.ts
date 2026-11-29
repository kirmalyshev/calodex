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
