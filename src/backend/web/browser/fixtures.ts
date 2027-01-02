// What every spec here starts from: a signed-in, onboarded account, reached the way a person
// reaches it — through the front door and the provider button.
//
// NOTHING IS BYPASSED. The demo server serves both ends of the sign-in (`--demo` wires
// `demoProviders` and a verifier that trusts `demo:<provider>:<subject>`), so the state cookie, the
// callback, the exchange and the session mint are all the real ones. That is the only way this flow
// can be driven on a laptop at all: Apple refuses every origin a laptop has, and Google refuses all
// but loopback.

import { readFileSync } from "node:fs";
import { expect, test as base, type Page, type Locator } from "@playwright/test";

export const REAL_MODEL = process.env.EAIT_WEB_E2E_LLM === "real";

/** The fixture plate, as bytes — the demo analyzer seeds its answer from them. */
const MEAL_PHOTO = readFileSync("src/backend/web/browser/fixture-meal.png");

/**
 * One meal logged on this page's account, through the photo route the app itself uses.
 *
 * What every spec that lands on `#/` needs now that an account which has never logged meets the
 * first-meal flow there instead of the diary (#42): a spec that IS about the diary seeds one meal
 * first, the way a returning account arrives with one. Nothing is bypassed — this is a real photo
 * turn against the demo analyzer, under the session's own bearer.
 */
export async function logMeal(page: Page) {
  const res = await page.request.post("/v1/meals/photo", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
    multipart: {
      photo: { name: "meal.png", mimeType: "image/png", buffer: MEAL_PHOTO },
      clientId: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
    },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** The answers the onboarding questions take, by the prompt id the page names. */
const ANSWERS: Record<string, string> = {
  goal: "lose",
  sex: "male",
  birth_year: "1988",
  height_cm: "182",
  weight_kg: "98",
  activity: "some",
  target_weight_kg: "92",
  pace: "steady",
  counted_before: "stopped",
  streak_goal_days: "14",
  diet: "balanced",
  country: "de",
};

/**
 * Sign in the way a person does under S8: the welcome's "I already have an account" door, the
 * consent the form carries, and the provider's own page after it. `subject` is the
 * account: two are two people.
 */
export async function signIn(page: Page, subject: string, provider: "apple" | "google" = "google") {
  await page.goto("/start");
  await page.getByRole("link", { name: /already have an account/i }).click();
  await expect(page).toHaveURL(/\/start\/signup/);
  // The consent rides the submit hidden — the kickoff refuses a POST without it.
  await page.getByRole("button", { name: new RegExp(`Continue with ${provider}`, "i") }).click();
  // The demo authorize screen, standing where Apple's or Google's would be.
  await page.getByRole("textbox").fill(subject);
  await page.getByRole("button").click();
  // A fresh account lands back on the questions; an answered session account lands on the
  // country screen that follows sign-up.
  await expect(page).toHaveURL(/\/start\/(q|country)/);
}

/** How long one page of the walk may take to arrive — a full page load on a host at load 80, not a quiet laptop. */
const NEXT_PAGE_MS = 20_000;

/** Answer whatever question is open until the plan appears. `extra` overrides per prompt id —
 * an array ticks those checkboxes, which is how a chips answer like restrictions is given. */
/** Answer the walk to the plan, or until the question `until` is open (left unanswered). */
export async function onboard(page: Page, extra: Record<string, string | string[]> = {}, until?: string) {
  const answers: Record<string, string | string[]> = { ...ANSWERS, ...extra };
  // THE WALK IS ~40 PAGE LOADS, and the 30 s test budget was sized for a quiet host: under load 37-86
  // (release gates 47, 48, 52, #3510) the same walk needs more than that, and every spec that
  // calls it (smoke, signup, referral, onboarding) timed out in the middle of a step that was
  // still making progress. `slow()` triples THIS test's budget; the per-step waits below stay
  // short enough that a page that never arrives still fails on its own message.
  test.slow();
  for (let i = 0; i < 40; i++) {
    if (/\/start\/plan/.test(page.url())) return;
    // The click that ended the last turn only STARTED a navigation: counting elements now can see
    // neither a question nor a Continue link, read that as "nothing left to answer" and stop on a
    // moment card (the ontrack one, under load). Wait for what the next page is made of first.
    await Promise.race([
      page.locator('input[name="prompt"], a.cta').first().waitFor({ state: "attached", timeout: NEXT_PAGE_MS }), // the prompt input is type=hidden: never "visible"
      page.waitForURL(/\/start\/plan/, { timeout: NEXT_PAGE_MS }),
    ]).catch(() => {});
    if (/\/start\/plan/.test(page.url())) return;
    const promptEl = page.locator('input[name="prompt"]').first();
    const prompt = (await promptEl.count()) ? await promptEl.getAttribute("value") : null;
    if (!prompt) {
      // A moment card, not a question: its Continue is a link.
      const cta = page.locator("a.cta");
      if (await cta.count()) await cta.first().click();
      else break;
      continue;
    }
    if (prompt === until) return;
    const answer = answers[prompt];
    if (Array.isArray(answer)) {
      for (const v of answer) {
        await page.locator(`label.opt:has(input[name="answer"][value="${v}"])`).click();
      }
      // The page's own submit, inside <main>: the consent banner docks after it with two submits
      // of its own, and a click on one of those answers the banner, not the question. Playwright
      // refuses a click the banner would intercept, so this also proves Continue stays reachable.
      await page.locator('main button[type="submit"]').last().click();
      continue;
    }
    if (answer === undefined) {
      // The questions with no entry above: the chips answered by choosing nothing, and any
      // free-text one, which takes an empty line. Both submit the same way.
      const text = page.locator('input[type="text"][name="answer"], input[type="number"][name="answer"]');
      if (await text.count() && await text.first().isVisible()) await text.first().fill("0");
      await page.locator('main button[type="submit"]').last().click();
      continue;
    }
    // A choice is its LABEL — the radios sit inside it, drawn away by the card styles.
    // Except the pace slider's rows, which the script replaces and hides: check the input itself.
    const row = page.locator(`label.opt:has(input[name="answer"][value="${answer}"])`);
    if (await row.count()) {
      if (await row.first().isVisible()) await row.first().click();
      else await page.locator(`input[name="answer"][value="${answer}"]`).check({ force: true });
      await page.locator('main button[type="submit"]').last().click();
      continue;
    }
    const field = page.locator('input[name="answer"]').first();
    // The ruler's own input is hidden once the script runs — the script IS the thing under test
    // in the drag paths; here the field is the wire, so it is set straight.
    if (await field.isVisible()) await field.fill(answer);
    else await field.evaluate((el, v) => { (el as { value: string }).value = String(v); }, answer);
    await page.locator('main button[type="submit"]').last().click();
  }
  if (until === undefined) await expect(page).toHaveURL(/\/start\/plan/);
  else throw new Error(`the walk never opened ${until}`);
}

/** Ask something in the chat and wait for the answer that follows it. */
export async function ask(page: Page, text: string): Promise<string> {
  const before = await page.locator("p.bubble").count();
  await page.getByPlaceholder("What did you eat?").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("p.bubble")).not.toHaveCount(before);
  return (await page.locator("p.bubble").last().innerText()).trim();
}

/**
 * The ten questions, answered in ONE request instead of ten form posts.
 *
 * The same decision the Maestro suite made — eleven of its flows start from a seeded account rather
 * than replaying onboarding, because a test that is not about onboarding should not pay for it. The
 * SIGN-IN is still driven through the front door, because that is the thing worth proving; what is
 * skipped is the questionnaire behind it, written through the same profile route the page uses.
 *
 * The session cookie IS a session token, so the API takes it as a bearer. Nothing is bypassed: this
 * is the account that just signed in, writing its own profile.
 */
export async function onboardFast(page: Page) {
  const res = await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}`, "content-type": "application/json" },
    data: {
      goal: "lose", sex: "male", birth_year: 1988, height_cm: 182, weight_kg: 98,
      target_weight_kg: 92, activity: "some", pace: "steady", counted_before: "stopped",
      barriers: ["too_long"], situations: ["evenings"], country: "de",
      // The streak goal ANSWERED (#3933): Home asks it of any account with a meal and none, so a
      // spec about anything else starts past the ask, as a returning account does.
      // `streakUnasked` puts the account before it.
      streak_goal_days: 14,
      restrictions: [], complete_onboarding: true,
    },
  });
  expect(res.status()).toBe(200);
}

/** The account as Home finds it before the streak ask (#3933): no goal yet. */
export async function streakUnasked(page: Page) {
  const res = await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}`, "content-type": "application/json" },
    data: { streak_goal_days: null },
  });
  expect(res.status()).toBe(200);
}

/** The signed-in account's session cookie, which IS a session token — see `onboardFast`. */
export async function sessionToken(page: Page): Promise<string> {
  const jar = await page.context().cookies();
  const token = jar.find((c) => c.name === "eait_web")?.value;
  if (!token) throw new Error("no session cookie: sign in first");
  return token;
}

export const test = base.extend<{ signedIn: Page; inWebApp: Page }>({
  /** A fresh account per test: the subject is unique, so nothing leaks between them. */
  signedIn: async ({ page }, use, testInfo) => {
    await signIn(page, `pw-${testInfo.testId}-${Date.now()}`);
    await onboardFast(page);
    await page.goto("/start/chat");
    await use(page);
  },
  /** The same, landed in the web APPLICATION's chat rather than `/start`'s. The `app` project's specs. */
  inWebApp: async ({ page }, use, testInfo) => {
    await signIn(page, `pw-${testInfo.testId}-${Date.now()}`);
    await onboardFast(page);
    // Chromium ships the speech API, so the composer would draw the mic (#570) in place of an empty
    // field's Send, which every spec here waits for. `app-voice.pw.ts` puts a stub back.
    await page.addInitScript("delete window.SpeechRecognition; delete window.webkitSpeechRecognition;");
    await page.goto("/#/chat");
    await use(page);
  },
});

export { expect };

/** A failed line's one place for Resend: the red "!" and its menu (#1511). */
export async function resendFailed(line: Locator): Promise<void> {
  await line.first().locator(".bang").click();
  await line.first().locator(".failmenu").getByRole("button", { name: "Resend" }).click();
}
