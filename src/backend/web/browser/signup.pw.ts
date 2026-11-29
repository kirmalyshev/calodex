// The anonymous S8 flow, driven the way a person drives it: the questions run before any
// sign-in on an account the first answer creates, and the walk reaches the product without one.
// Sign-in is still the way to keep the account, chosen afterwards rather than required inside it.
//
// `start.test.ts` drives every one of these routes with `Request` objects — the sessionless
// answer, the consent POST, the callback's account attach, the deferred question — so what is
// here is what only a browser can show: the COOKIE. The account the questions ran on is the
// account the optional sign-in attaches to, and the only carrier between the two is `eait_web`
// as a real browser holds it.
import { expect, onboard, test } from "./fixtures.ts";

test("answers before an account, the walk without sign-up, and an optional sign-in after it", async ({ page }) => {
  await page.goto("/start");
  // The welcome offers the questions and the sign-in — the providers are NOT here (S8): the
  // sign-up screen is where consent and the buttons live.
  await expect(page.getByRole("link", { name: "Get started", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "I already have an account" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Continue with/i })).toHaveCount(0);

  await page.getByRole("link", { name: "Get started", exact: true }).click();
  await expect(page).toHaveURL(/\/start\/q/);

  // The whole walk with NO sign-in — the account exists because the first answer made it.
  await onboard(page);
  await expect(page.locator(".pln .hd")).toContainText("Goal:");

  // The plan's way on is the streak goal; after it the deferred country is next, not sign-up.
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/start\/streak/);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/start\/country/);
  // A country is a card: the label carries the radio, Continue posts it.
  await page.locator('label.opt:has(input[value="de"])').click();
  await page.locator('main button[type="submit"]').last().click();

  // The handoff: this deployment has no web application, so the product's own thread is it —
  // still anonymous.
  await expect(page).toHaveURL(/\/start\/chat/);

  // Sign-in stays available, but as a choice after the walk rather than a step inside it. The
  // provider attaches to the same session account: the cookie is the only carrier between the two.
  await page.goto("/start/signup");
  // The byline IS the agreement — `terms` rides the submit hidden; only marketing is a box, and
  // an unticked one.
  await expect(page.locator('input[name="terms"]')).toHaveValue("yes");
  await expect(page.locator('input[name="marketing"]')).toBeVisible();
  await page.getByRole("button", { name: /Continue with Google/i }).click();
  // The demo authorize screen, standing where Google's would be.
  await page.getByRole("textbox").fill(`pw-s8-${Date.now()}`);
  await page.getByRole("button").click();
  await expect(page).toHaveURL(/\/start\/chat/);

  await page.locator('input[type="file"]').setInputFiles("src/backend/web/browser/fixture-meal.png");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator("div.card")).toContainText("kcal");
});

// ieat-app#3417: the email pill was a link to the POST-only kickoff, so a click reloaded the
// sign-up page and the flow was unreachable. It is a submit of `form id="signup"` now — the
// association no `toContain` can prove — so a real engine clicks it and must land on the
// address page the consent cookie it minted lets render.
test("the email pill is a real submit: the click reaches the code flow (ieat-app#3417)", async ({ page }) => {
  await page.goto("/start/signup");
  await page.getByRole("button", { name: /Continue with email/i }).click();
  await expect(page).toHaveURL(/\/start\/email\/address/);
  await page.getByRole("textbox").fill(`pw-3417-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page).toHaveURL(/\/start\/email\/code/);
});

// The walk's numbers are spoken in the units on screen — en-GB pins metric (98 kg,
// not 98 lb), so the answers below are metric numbers and the floors hold.
test.use({ locale: "en-GB" });

