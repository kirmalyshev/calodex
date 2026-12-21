// The anonymous W3 flow (#3752), driven end to end in a real browser on the web application's
// origin: `/` with no session goes into `/start`; the questions → the plan → the offer →
// the country → the first meal never pass through sign-up. Sign-in stays optional in Account,
// where it attaches an identity to the same account — and a returning browser lands on the app.
//
// This spec runs in the `app` project because the last leg IS the app: the country POST's 303
// to `/` is the handoff, and the first-meal screen is what `/#/` draws for an account that has
// never logged.

import { expect, onboard, sessionToken, test } from "./fixtures.ts";

test("the whole anonymous walk, then optional sign-in in Account — and back", async ({ page, browser }) => {
  // The whole walk plus the 17 loader (5.5 s before the plan draws) outgrows the default 30 s.
  test.slow();

  // A browser with no session is not a sign-in wall: the app sends it into anonymous onboarding.
  await page.goto("/");
  await expect(page).toHaveURL(/\/start$/);
  await page.getByRole("link", { name: "Get started", exact: true }).click();

  // ── Answers → the plan ──────────────────────────────────────────────────────────────────
  // High cholesterol declared at the medical chips, so the outcome card draws the sat-fat limit.
  await onboard(page, { medical: ["ldl"] });

  // ── The plan ────────────────────────────────────────────────────────────────────────────
  await expect(page).toHaveURL(/\/start\/plan/);
  await expect(page.locator(".pln .hd")).toContainText("Goal:");
  await expect(page.locator(".pgraph .draw1")).toBeVisible();
  await expect(page.locator(".pln .kcb")).toContainText("kcal");
  await expect(page.locator(".pln .pib")).toContainText("Saturated fat");

  // ── The offer (unsold here), then straight to the deferred country — never a streak or a sign-up ─
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/start\/country/);

  // ── The country, then the product, still anonymous ──────────────────────────────────────
  await expect(page.locator(".cty .srch input")).toBeVisible();
  // The hint is drawn preselected, in place — one checked radio, and `other` last.
  await expect(page.locator('.cty .opt input[checked]')).toHaveCount(1);
  expect(await page.locator('.cty .opt input').last().getAttribute("value")).toBe("other");
  const query = page.locator(".cty .srch input");
  const checked = page.locator(".cty input:checked");
  await query.fill("Sudan");
  await expect(page.locator(".cty .opt:not(.hide) input").first()).toHaveValue("sd");
  await query.press("Enter");
  await expect(checked).toHaveValue("sd");
  await query.fill("Germny");
  await query.press("Enter");
  await expect(checked).toHaveCount(0);
  await page.locator('.cty .opt:has(input[value="de"])').click();
  await expect(checked).toHaveValue("de");
  await query.fill("zzzzz");
  await expect(checked).toHaveCount(0);
  await query.fill("");
  await expect(page.locator(".cty .opt:not(.hide)")).toHaveCount(250);
  // Search narrows live — "mex" leaves Mexico and the sentinel, "zzz" leaves only the sentinel.
  await page.locator(".cty .srch input").fill("mex");
  await expect(page.locator(".cty .opt:not(.hide)")).toHaveCount(2);
  // A unique match is picked as it appears, and the sentinel never counts as one.
  await expect(page.locator('.cty .opt input[value="mx"]')).toBeChecked();
  // Enter on several matches checks the first visible one and stays on the page.
  await page.locator(".cty .srch input").fill("an");
  await page.locator(".cty .srch input").press("Enter");
  await expect(page).toHaveURL(/\/start\/country$/);
  await expect(page.locator(".cty .opt:not(.hide) input").first()).toBeChecked();
  await page.locator(".cty .srch input").fill("zzz");
  await expect(page.locator(".cty .opt:not(.hide)")).toHaveCount(1);
  await page.locator(".cty .srch input").fill("");
  await page.locator('.cty .opt:has(input[value="de"])').click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // ── The first meal, in the app. No sign-up screen stood anywhere in the walk. ──────────
  await expect(page.getByRole("button", { name: "Upload a photo" })).toBeVisible();

  // The answers live on the account — the profile, read back over the session's own bearer.
  const me = await page.request.get("/api/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const body = await me.json();
  expect(body.profile.goal).toBe("lose");
  expect(body.profile.sex).toBe("male");
  expect(body.profile.country).toBe("de");
  expect(body.profile.onboarded_at).not.toBeNull();

  // ── Sign-in is optional, and only offered from Account ─────────────────────────────────
  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("link", { name: "Save your diary" }).click();
  await expect(page).toHaveURL(/\/start\/signup/);
  // `terms` rides the submit hidden — continuing is the agreement — and the marketing box is
  // drawn unticked: marketing consent is a choice, not a default.
  await expect(page.locator('input[name="terms"]')).toHaveValue("yes");
  await expect(page.locator('input[name="marketing"]')).not.toBeChecked();
  await page.locator('input[name="marketing"]').check();
  const kickoff = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/start/auth/google"));
  await page.getByRole("button", { name: /Continue with Google/i }).click();
  expect((await kickoff).postData() ?? "").toContain("marketing");
  const subject = `pw-anon-${Date.now()}`;
  await page.getByRole("textbox").fill(subject);
  await page.getByRole("button").click();

  // The identity attached to the anonymous walk's own account, which returns to the product.
  await page.waitForURL(/\/($|#)/);
  await expect(page.getByRole("button", { name: "Upload a photo" })).toBeVisible();
  const after = await page.request.get("/api/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  expect((await after.json()).profile.user_id).toBe(body.profile.user_id);

  // ── And back: a returning account signs in and lands on the app, no onboarding ──────────
  const other = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const returning = await other.newPage();
  await returning.goto("/start");
  await returning.getByRole("link", { name: /already have an account/i }).click();
  await returning.getByRole("button", { name: /Continue with Google/i }).click();
  await returning.getByRole("textbox").fill(subject); // the same identity
  await returning.getByRole("button").click();
  // Home — `/#/` — with no question, no reveal, no country. The account is where it was, and the
  // app's own chrome is the assertion: the Home tab is on screen.
  await returning.waitForURL(/\/($|#)/);
  await expect(returning.getByRole("link", { name: "Home" })).toBeVisible();
  await expect(returning.locator('input[name="prompt"]')).toHaveCount(0);
  await other.close();
});

// The walk's numbers are spoken in the units on screen — en-GB pins metric (98 kg,
// not 98 lb), so the answers below are metric numbers and the floors hold.
test.use({ locale: "en-GB" });
