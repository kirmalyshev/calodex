// The per-account funnel (kirmalyshev/calodex#812), driven in a real browser.
//
// Same reason this file exists as admin-range.pw.ts: the admin page is one template literal, so
// no compiler and no unit test ever runs its script. Under test is the page's own rendering —
// every /admin/api/* answer is stubbed: the aggregate's paid step, the per-account list, and the
// stored journal an expanded row draws, with its revisit and back marks.

import { expect, test, type Page } from "@playwright/test";
import { adminPage } from "../../api/admin.page.ts";

const NONCE = "pw-nonce";

/** The policy `adminRoutes` serves the page under. Copied so a CSP violation still fails here. */
const CSP =
  `default-src 'none'; style-src 'nonce-${NONCE}'; script-src 'nonce-${NONCE}'; `
  + "connect-src 'self'; font-src 'self'; img-src data: blob:; base-uri 'none'; form-action 'none'; "
  + "frame-ancestors 'none'";

const USER = "11111111-2222-3333-4444-555555555555";
const RANGE = { from: null, to: null, days: 30 };

const FUNNEL = {
  range: RANGE, contentVersion: 7, sessions: 3, completed: 2, paywallSince: "2026-11-01T00:00:00.000Z",
  paid: { converted: 1, viaPaywall: 1, trial: 0, lifetime: 0, monthly: 1, yearly: 0, other: 0, medianMs: 7200000 },
  rows: [
    { place: "welcome", views: 3, people: 3, answers: 0, backs: 0, rejects: 0, medianMs: null },
    { place: "summary", views: 3, people: 3, answers: 0, backs: 0, rejects: 0, medianMs: null },
    { place: "paywall", views: 2, people: 2, answers: 1, backs: 0, rejects: 0, medianMs: null },
  ],
};

const ACCOUNTS = {
  range: RANGE, nextCursor: null,
  accounts: [{
    userId: USER, lang: "en", country: "de", startedAt: "2026-11-08T10:00:00.000Z",
    lastPlace: "summary", sessions: 1, completed: true, paywall: true,
    paid: { kind: "monthly", productId: "monthly_499", msFromStart: 7200000, live: true },
  }, {
    userId: "99999999-8888-7777-6666-555555555555", lang: "de", country: "at",
    startedAt: "2026-11-07T09:00:00.000Z", lastPlace: "goal", sessions: 2,
    completed: false, paywall: false, paid: null,
  }, {
    userId: "77777777-6666-5555-4444-333333333333", lang: "en", country: "gb",
    startedAt: "2026-11-06T08:00:00.000Z", lastPlace: "summary", sessions: 1,
    completed: true, paywall: true,
    paid: { kind: "trial", productId: "monthly_499", msFromStart: 60000, live: false },
  }, {
    userId: "55555555-4444-3333-2222-111111111111", lang: "en", country: "us",
    startedAt: "2026-11-05T07:00:00.000Z", lastPlace: "paywall", sessions: 1,
    completed: true, paywall: true, paywallResult: "declined", paid: null,
  }, {
    // ieat-app#3326: declined, then bought later — the last screen must not read as a decline.
    userId: "44444444-3333-2222-1111-000000000000", lang: "en", country: "us",
    startedAt: "2026-11-04T07:00:00.000Z", lastPlace: "paywall", sessions: 1,
    completed: true, paywall: true, paywallResult: "declined",
    paid: { kind: "monthly", productId: "monthly_499", msFromStart: 240000, live: true },
  }, {
    // A grant older than the run is not a payment this run caused: the decline stands.
    userId: "33333333-2222-1111-0000-999999999999", lang: "en", country: "us",
    startedAt: "2026-11-03T07:00:00.000Z", lastPlace: "paywall", sessions: 1,
    completed: true, paywall: true, paywallResult: "declined",
    paid: { kind: "monthly", productId: "monthly_499", msFromStart: null, live: true },
  }, {
    // ieat-app#3832: the exit offer is its own outcome even when the run continued afterwards.
    userId: "66666666-5555-4444-3333-222222222222", lang: "en", country: "us",
    startedAt: "2026-11-02T07:00:00.000Z", lastPlace: "country", sessions: 1,
    completed: true, paywall: true, paywallResult: "declined",
    exitOfferSeen: true, exitOfferResult: "declined", paid: null,
  }, {
    userId: "22222222-1111-0000-9999-888888888888", lang: "en", country: "us",
    startedAt: "2026-11-01T07:00:00.000Z", lastPlace: "country", sessions: 1,
    completed: true, paywall: true, paywallResult: "purchased",
    exitOfferSeen: true, exitOfferResult: "bought",
    paid: { kind: "yearly", productId: "yearly_offer_2399", msFromStart: 180000, live: true },
  }],
};

const JOURNAL = {
  ...ACCOUNTS.accounts[0],
  events: [
    { sessionId: "sess-aaaa-1", place: "welcome", action: "view", contentVersion: 7, ms: null, field: null, value: null, at: "2026-11-08T10:00:00.000Z" },
    { sessionId: "sess-aaaa-1", place: "goal", action: "view", contentVersion: 7, ms: null, field: null, value: null, at: "2026-11-08T10:00:05.000Z" },
    { sessionId: "sess-aaaa-1", place: "goal", action: "answer", contentVersion: 7, ms: 4200, field: "goal", value: "lose", at: "2026-11-08T10:00:09.000Z" },
    { sessionId: "sess-aaaa-1", place: "goal", action: "back", contentVersion: 7, ms: null, field: null, value: null, at: "2026-11-08T10:00:12.000Z" },
    { sessionId: "sess-aaaa-1", place: "goal", action: "view", contentVersion: 7, ms: null, field: null, value: null, at: "2026-11-08T10:00:15.000Z" },
    { sessionId: "sess-aaaa-1", place: "baseline", action: "view", contentVersion: 7, ms: null, field: null, value: null, at: "2026-11-08T10:00:20.000Z" },
    { sessionId: "sess-aaaa-1", place: "summary", action: "view", contentVersion: 7, ms: null, field: null, value: null, at: "2026-11-08T10:00:30.000Z" },
    { sessionId: "sess-aaaa-1", place: "summary", action: "complete", contentVersion: 7, ms: null, field: null, value: null, at: "2026-11-08T10:01:00.000Z" },
  ],
  // ieat-app#3194: the run as served. The welcome copy carries markup on purpose — it must read as text.
  runs: [{
    sessionId: "sess-aaaa-1", contentVersion: 7,
    experiment: { id: "abcd1234-0000-0000-0000-000000000000", arm: "variant 2", fellBack: false }, lang: "de",
    served: { at: "2026-11-08T09:59:58.000Z", surface: "app", screens: { baseline: { template: "evening-beat", version: 3 } } },
    copy: { welcome: "Hallo <b>du</b>\n[Los]", baseline: "So geht es\n[Weiter]" },
  }],
};

/** Two runs nothing can render the words of: one never recorded, one whose version's copy is gone. */
const QUIT = "99999999-8888-7777-6666-555555555555";
const QUIT_JOURNAL = {
  ...ACCOUNTS.accounts[1],
  events: [
    { sessionId: "q-1", place: "welcome", action: "view", contentVersion: 4, ms: null, field: null, value: null, at: "2026-11-07T09:00:00.000Z" },
    { sessionId: "q-2", place: "goal", action: "view", contentVersion: 5, ms: null, field: null, value: null, at: "2026-11-07T10:00:00.000Z" },
  ],
  runs: [
    { sessionId: "q-1", contentVersion: 4, experiment: null, lang: null, served: null, copy: null },
    { sessionId: "q-2", contentVersion: 5, experiment: { id: "99990000-0000-0000-0000-000000000000", arm: "variant 2", fellBack: true }, lang: "de", served: { at: "2026-11-07T09:59:00.000Z", surface: "app", screens: {} }, copy: null },
  ],
};

async function stub(page: Page) {
  const json = (body: unknown) =>
    ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/admin", (r) => r.fulfill({
    status: 200, contentType: "text/html; charset=utf-8",
    headers: { "content-security-policy": CSP }, body: adminPage(NONCE),
  }));
  await page.route("**/start/session/token", (r) => r.fulfill(json({ token: "pw-not-a-real-bearer" })));
  await page.route("**/admin/api/push-templates**", (r) => r.fulfill(json({
    rows: [], langs: ["en"], meta: { placeholders: [] }, keys: [],
  })));
  await page.route("**/admin/api/funnel**", (r) => r.fulfill(json(FUNNEL)));
  await page.route("**/admin/api/funnel/users**", (r) => r.fulfill(json(ACCOUNTS)));
  await page.route(`**/admin/api/users/${USER}/onboarding**`, (r) => r.fulfill(json(JOURNAL)));
  await page.route(`**/admin/api/users/${QUIT}/onboarding**`, (r) => r.fulfill(json(QUIT_JOURNAL)));
}

/** Console errors are a failure, not noise: this page has no build step to catch them first. */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

test("a purchase that never met the paywall cannot push the funnel past 100% (ieat-app#3339)", async ({ page }) => {
  await stub(page);
  const row = (place: string, people: number, reached: number) =>
    ({ place, views: people, people, reached, answers: 0, backs: 0, rejects: 0, medianMs: null });
  await page.route((u) => u.pathname === "/admin/api/funnel", (r) => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({
      ...FUNNEL, sessions: 158, completed: 5,
      // 10 paid, 8 of them saw the plans: the other two bought on the web.
      paid: { ...FUNNEL.paid, converted: 10, viaPaywall: 8, monthly: 10 },
      // `complete` 5 is below the 9 who reached the plans (lost events), and signup is reached by 100 who never paid.
      rows: [row("welcome", 150, 158), row("target", 100, 120), row("summary", 90, 100), row("paywall", 9, 100), row("signup", 5, 100)],
    }),
  }));
  await page.goto("/admin#funnel");
  const kpis = page.locator("#funnel-kpi > div");
  await expect(kpis.nth(2)).toContainText("88.9%");
  await expect(page.locator("#funnel-path")).toContainText("2 paid without being shown the plans");
  // No step is above the first, and no gap reads "joined here": the early screens that were never
  // recorded for some runs are counted as passed.
  const pcts = await page.locator("#funnel-path .fp-c1").allTextContents();
  for (const p of pcts) if (p !== "% of first") expect(parseInt(p, 10)).toBeLessThanOrEqual(100);
  await expect(page.locator("#funnel-path")).not.toContainText("joined here");
  // Every flow place stays, sign-up included, and the plan breakdown covers all 10 who paid.
  const names = await page.locator("#funnel-path .fp-nm").evaluateAll((els) => els.map((e) => e.childNodes[0]!.textContent));
  expect(names).toEqual(expect.arrayContaining(["Saw their plan", "Saw the plans sheet", "Converted to paid", "Saw the sign-up screen"]));
  await expect(page.locator("#funnel-path .fp-pay")).toContainText("10 monthly");
  // From the plans on, a gap is a number, not a click into a list of runs that never completed.
  const gaps = await page.locator("#funnel-path .fp-gap").evaluateAll((els) => els.map((e) => e.classList.contains("fp-jump")));
  expect(gaps.at(-1)).toBe(false);
  expect(gaps[0]).toBe(true);
});

test("the paywall interstitial steps count people actually shown, not everybody who passed them", async ({ page }) => {
  await stub(page);
  const row = (place: string, people: number, reached: number) =>
    ({ place, views: people, people, reached, answers: 0, backs: 0, rejects: 0, medianMs: null });
  await page.route((u) => u.pathname === "/admin/api/funnel", (r) => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({
      ...FUNNEL,
      rows: [
        row("welcome", 10, 10), row("summary", 9, 10), row("paywall", 8, 10),
        row("paywall_try", 5, 10), row("paywall_offer", 3, 10), row("country", 7, 10),
      ],
    }),
  }));
  await page.goto("/admin#funnel");
  const step = async (name: string) => page.locator("#funnel-path .fp-st", { hasText: name }).locator(".fp-cnt").textContent();
  // The plans sheet keeps the lost-outbox count (10 reached it or passed it); only the optional
  // interstitials count their own viewers, because passing them is what the next step already says.
  expect(await step("Saw the plans sheet")).toBe("10");
  expect(await step("Saw the trial offer")).toBe("5");
  expect(await step("Saw the exit offer")).toBe("3");
  await expect(page.locator("#funnel-path")).toContainText("joined here");
  await expect(page.locator("#funnel-scope")).toContainText("trial/exit offers count people actually shown");
  await expect(page.getByText(/Between ordinary steps/)).toBeVisible();
});

test("the funnel shows conversion to paid, the account rows, and an expanded journal", async ({ page }) => {
  const errors = watchConsole(page);
  await stub(page);
  await page.goto("/admin#funnel");
  await expect(page.locator("#app")).toBeVisible();

  // ieat-app#3326: payment is the headline — paid / started first, completion a secondary tile.
  const kpis = page.locator("#funnel-kpi > div");
  await expect(kpis.nth(0)).toContainText("Paid / started");
  await expect(kpis.nth(0)).toContainText("33.3%");
  await expect(kpis.nth(0)).toContainText("1 paid of 3 started");
  await expect(kpis.nth(1)).toContainText("Reached paywall");
  await expect(kpis.nth(1)).toContainText("66.7%");
  await expect(kpis.nth(2)).toContainText("Paywall → paid");
  await expect(kpis.nth(2)).toContainText("50.0%");
  await expect(kpis.nth(2)).toContainText("1 of 2 who saw the plans");
  // ieat-app#3339: paywall views exist only since a date, and the tile says so under All time.
  await expect(kpis.nth(1)).toContainText("paywall views recorded since 2026-11-01");
  await expect(kpis.nth(3)).toContainText("Completion");
  // The steps run in the order the flow runs: the questions are answered BEFORE the paywall,
  // and the paid row is last.
  const names = await page.locator("#funnel-path .fp-nm").evaluateAll((els) => els.map((e) => e.childNodes[0]!.textContent));
  expect(names).toEqual(["Saw the welcome screen", "Saw their plan", "Answered the questions", "Saw the plans sheet", "Converted to paid"]);

  // The aggregate's last step is the payment, off the server's own record.
  const path = page.locator("#funnel-path");
  await expect(path).toContainText("Converted to paid");
  await expect(path).toContainText("1 monthly");
  await expect(path).toContainText("2h");

  // One row per account that started: id, where they stopped, the finished/paywall/paid flags.
  const row = page.locator("#funnel-users .fa-row", { hasText: USER.slice(0, 8) });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Saw their plan");
  await expect(row).toContainText("answered the questions");
  await expect(row).toContainText("reached the plan unpaid");
  await expect(row).toContainText("monthly · 2h");

  // A run that stopped before finishing says so — the last screen alone read as an outcome.
  const quit = page.locator("#funnel-users .fa-row", { hasText: "99999999" });
  await expect(quit).toContainText("left at Chose a goal");

  // The plans sheet is a place (ieat-app#3136): a decline reads as its own last screen, with the
  // result — not as "left at sign-up".
  const declined = page.locator("#funnel-users .fa-row", { hasText: "55555555" });
  await expect(declined).toContainText("Paywall · declined");

  await expect(page.locator("#funnel-users .fa-row", { hasText: "44444444" })).toContainText("Paywall · paid");
  await expect(page.locator("#funnel-users .fa-row", { hasText: "44444444" })).not.toContainText("declined");

  await expect(page.locator("#funnel-users .fa-row", { hasText: "33333333" })).toContainText("Paywall · declined");

  // ieat-app#3832: the exit offer outranks the ordinary paywall wording and carries its own chips.
  const offerDeclined = page.locator("#funnel-users .fa-row", { hasText: "66666666" });
  await expect(offerDeclined).toContainText("Exit offer · declined");
  await expect(offerDeclined).toContainText("saw exit offer");
  const offerBought = page.locator("#funnel-users .fa-row", { hasText: "22222222" });
  await expect(offerBought).toContainText("Exit offer · bought");
  await expect(offerBought).toContainText("bought exit offer");

  // A record that lapsed is named, not read as still paying.
  await expect(page.locator("#funnel-users .fa-row", { hasText: "77777777" })).toContainText("trial ended");

  // Expanding fetches the journal: every event in order, grouped by run, with the revisit and
  // the back marked — and never an innerHTML sink on the way (server data is textContent).
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  const flow = page.locator(".fa-open");
  await expect(flow).toContainText("Run 1");
  await expect(flow).toContainText("went back");
  // The second `goal` view follows a `back` action: exactly one "↩ back" mark.
  await expect(flow.locator(".chip", { hasText: "↩ back" })).toHaveCount(1);
  await expect(flow).toContainText("lose");
  await expect(flow).toContainText("4s");
  // ieat-app#3194: the run header names the arm, language and surface; the template beat says so;
  // the copy as served opens on demand and is text, never markup.
  await expect(flow.locator(".fl-h")).toContainText("content v7 · exp abcd1234 · variant 2 · de · app");
  await expect(flow.locator(".chip", { hasText: "template evening-beat@v3" })).toHaveCount(1);
  const welcome = flow.locator(".fl-copy").first();
  await expect(welcome.locator("pre")).toBeHidden();
  await welcome.locator("summary").click();
  await expect(welcome.locator("pre")).toHaveText("Hallo <b>du</b>\n[Los]");
  await expect(welcome.locator("b")).toHaveCount(0);
  await expect(flow.locator(".fl-copy")).toHaveCount(2);
  // A run nothing recorded says so; a recorded run whose version's words are gone says that.
  await page.locator("#funnel-users .fa-row", { hasText: "99999999" }).click();
  const lost = page.locator(".fa-open").filter({ hasText: "Run 2" });
  await expect(lost.locator(".fl-h").first()).toContainText("content v4 · no experiment · language not recorded · surface not recorded");
  await expect(lost.locator(".fl-note").first()).toHaveText("copy not recorded");
  await expect(lost.locator(".fl-h").nth(1)).toContainText("content v5 · exp 99990000 · variant 2 · fell back (saw v5) · de · app");
  await expect(lost.locator(".fl-note").nth(1)).toHaveText("copy for v5 not kept");
  await expect(lost.locator(".fl-copy")).toHaveCount(0);
  await page.locator("#funnel-users .fa-row", { hasText: "99999999" }).click();

  // The row is a keyboard button too: Enter opens, Enter again closes.
  await row.click();
  await expect(page.locator(".fa-open")).toHaveCount(0);
  await row.press("Enter");
  await expect(page.locator(".fa-open .fl-ev").first()).toBeVisible();

  expect(errors).toEqual([]);
});

test("the account page's Onboarding tab reads the same journal", async ({ page }) => {
  const errors = watchConsole(page);
  await stub(page);
  // The list, then the account's profile and cap — the pane loads them before the tab answers.
  await page.route("**/admin/api/users**", (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p.endsWith("/onboarding")) return r.fulfill(json(JOURNAL));
    if (p.endsWith("/cap")) return r.fulfill(json({ freeAnalyses: null, spent: 0, effective: 20 }));
    if (p.endsWith(`/${USER}`)) return r.fulfill(json({
      createdAt: "2026-11-01T00:00:00.000Z", providers: ["apple"], lang: "en",
      timezone: "Europe/Berlin", streakDays: 3, staff: false,
      onboardedAt: "2026-11-08T10:01:00.000Z", entitled: true,
      entitlement: { trial: false, expiresAt: "2026-12-08T00:00:00.000Z", lifetimeProductId: null },
      targets: { kcal: 2100, goal: "lose", paceKgPerWeek: -0.5 },
    }));
    return r.fulfill(json({
      users: [{
        userId: USER, email: "user@example.com", createdAt: "2026-11-01T00:00:00.000Z",
        providers: ["apple"], spent: 0, effective: 20, analysesToday: 0,
        lastSeen: "2026-11-10T10:00:00.000Z", pushDailyMax: null, pushOffers: false,
        staff: false, streakDays: 3, entitled: true, onboardedAt: "2026-11-08T10:01:00.000Z",
        lang: "en", country: "de",
      }],
      nextCursor: null, range: RANGE,
    }));
  });
  await page.route("**/admin/api/campaigns**", (r) => r.fulfill(json({
    killed: false, campaigns: [], copy: [], range: RANGE,
    options: { langs: ["en"], variants: ["default"], statuses: ["draft"], entitlement: [], streakBands: [], sinceLog: [], staffCount: 0 },
  })));

  await page.goto("/admin#accounts");
  await expect(page.locator("#app")).toBeVisible();
  await page.locator("#users tbody tr").first().click();
  await page.locator('[data-tab="onboarding"]').click();

  // The tab must load THIS account's stored journal — once upon a time it loaded the copy
  // editor's answer instead, because the tab's loader shared loadOnboarding's name.
  const flow = page.locator("#onboarding-flow");
  await expect(flow.locator(".fl-ev")).toHaveCount(8);
  await expect(flow).toContainText("went back");
  await expect(flow.locator(".chip", { hasText: "↩ back" })).toHaveCount(1);
  await expect(page.locator("#onboarding-summary")).toContainText("monthly · 2h");
  expect(errors).toEqual([]);
});

// Testers (ieat-app#2899): out of the funnel unless the box is ticked; the channel and a sandbox
// grant are chips on the row, and the account list filters by channel.
test("the include-testers box re-reads the funnel with testers=1, and a tester row carries its chips", async ({ page }) => {
  const errors = watchConsole(page);
  await stub(page);
  const tester = { ...ACCOUNTS.accounts[0], channel: "testflight", sandbox: true };
  await page.route("**/admin/api/funnel/users**", (r) => r.fulfill(json({ ...ACCOUNTS, accounts: [tester] })));
  await page.goto("/admin#funnel");
  await expect(page.locator("#funnel-scope")).toContainText("staff and known testers excluded");
  const row = page.locator("#funnel-users .fa-row", { hasText: USER.slice(0, 8) });
  await expect(row.locator(".chip", { hasText: "TestFlight" })).toBeVisible();
  await expect(row.locator(".chip", { hasText: "sandbox" })).toBeVisible();

  const withTesters = (path: RegExp) => page.waitForRequest((q) =>
    path.test(new URL(q.url()).pathname) && new URL(q.url()).searchParams.get("testers") === "1");
  const agg = withTesters(/\/admin\/api\/funnel$/);
  const list = withTesters(/\/admin\/api\/funnel\/users$/);
  await page.locator("#funnel-testers").check();
  await agg;
  await list;
  await expect(page.locator("#funnel-scope")).not.toContainText("known testers");
  expect(errors).toEqual([]);
});

test("the channel select re-reads the account list with channel=, and a row carries its chips", async ({ page }) => {
  const errors = watchConsole(page);
  await stub(page);
  await page.route("**/admin/api/users**", (r) => r.fulfill(json({
    users: [{
      userId: USER, email: "user@example.com", createdAt: "2026-11-01T00:00:00.000Z",
      providers: ["apple"], spent: 0, effective: 20, analysesToday: 0,
      lastSeen: "2026-11-10T10:00:00.000Z", pushDailyMax: null, pushOffers: false,
      staff: false, streakDays: 3, entitled: true, onboardedAt: "2026-11-08T10:01:00.000Z",
      lang: "en", country: "de", channel: "testflight", channelFirst: "testflight",
      entitlement: { trial: false, expiresAt: "2026-12-08T00:00:00.000Z", lifetimeProductId: null, sandbox: true },
    }],
    nextCursor: null, range: RANGE,
  })));
  await page.route("**/admin/api/campaigns**", (r) => r.fulfill(json({
    killed: false, campaigns: [], copy: [], range: RANGE,
    options: { langs: ["en"], variants: ["default"], statuses: ["draft"], entitlement: [], streakBands: [], sinceLog: [], staffCount: 0 },
  })));
  await page.goto("/admin#accounts");
  const first = page.locator("#users tbody tr").first();
  await expect(first.locator(".chip", { hasText: "TestFlight" })).toBeVisible();
  await expect(first.locator(".chip", { hasText: "sandbox" })).toBeVisible();

  const filtered = page.waitForRequest((q) => {
    const u = new URL(q.url());
    return u.pathname === "/admin/api/users" && u.searchParams.get("channel") === "testflight";
  });
  await page.locator("#users-channel").selectOption("testflight");
  await filtered;
  expect(errors).toEqual([]);
});

function json(body: unknown) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) } as const;
}

test("the funnel's dimension selects narrow the request and keep their choice (ieat-app#3196)", async ({ page }) => {
  const errors = watchConsole(page);
  await stub(page);
  const asked: string[] = [];
  const dims = { surface: ["app", "web"], app_version: ["3.1"], lang: ["de"], country: ["DE"], acq_source: ["asa"], arm: [{ experiment_id: "exp-12345678", arm: "7" }] };
  await page.route("**/admin/api/funnel**", (r) => {
    const u = new URL(r.request().url());
    if (!u.pathname.endsWith("/admin/api/funnel")) return r.fallback();
    asked.push(u.search);
    return r.fulfill(json({ ...FUNNEL, dimensions: dims }));
  });
  await page.goto("/admin#funnel");
  await expect(page.locator("#funnel-dim-surface option")).toHaveCount(3);
  await page.locator("#funnel-dim-surface").selectOption("web");
  await expect.poll(() => asked.some((q) => q.includes("surface=web"))).toBe(true);
  await page.locator("#funnel-dim-arm").selectOption({ label: "exp-1234 · arm 7" });
  await expect.poll(() => asked.some((q) => q.includes("surface=web") && q.includes("experiment=exp-12345678&arm=7"))).toBe(true);
  await expect(page.locator("#funnel-dim-surface")).toHaveValue("web");
  expect(errors).toEqual([]);
});

test("the Versions page puts two funnels side by side, the two latest first, under one set of filters (ieat-app#4518)", async ({ page }) => {
  const errors = watchConsole(page);
  await stub(page);
  const asked: string[] = [];
  const row = (place: string, reached: number) =>
    ({ place, views: reached, people: reached, reached, answers: 0, backs: 0, rejects: 0, medianMs: null });
  const dims = { surface: ["app", "web"], app_version: ["1.1.8", "1.1.9", "1.1.10"], lang: [], country: [], acq_source: [], arm: [] };
  const counts: Record<string, number[]> = { "1.1.8": [4, 4], "1.1.9": [8, 4], "1.1.10": [10, 9] };
  await page.route((u) => u.pathname === "/admin/api/funnel", (r) => {
    const u = new URL(r.request().url());
    asked.push(u.search);
    const [welcome, goal] = counts[u.searchParams.get("app_version") ?? ""] ?? [22, 17];
    return r.fulfill(json({ ...FUNNEL, sessions: welcome, rows: [row("welcome", welcome!), row("goal", goal!)],
      dimensions: dims, builds: { "1.1.9": ["320"], "1.1.10": ["321", "322"] } }));
  });
  await page.goto("/admin#versions");
  const a = page.locator("#version-a"), b = page.locator("#version-b");
  await expect(a).toHaveValue("1.1.9");
  await expect(b).toHaveValue("1.1.10");
  await expect(b.locator("option:checked")).toHaveText("1.1.10 (321, 322)");
  const goal = page.locator("#versions-path .vs-step").filter({ hasText: "Chose a goal" });
  await expect(goal.locator(".vs-side")).toHaveText(["450%", "990%"]);
  await expect(goal.locator(".chip.g")).toHaveText("+40 pp");
  await page.locator("#versions-dim-surface").selectOption("web");
  for (const v of ["1.1.9", "1.1.10"]) await expect.poll(() => asked.some((q) => q.includes("surface=web") && q.includes(`app_version=${v}`))).toBe(true);
  await a.selectOption("1.1.8");
  await expect(goal.locator(".vs-side")).toHaveText(["4100%", "990%"]);
  await expect(goal.locator(".chip.b")).toHaveText("-10 pp");
  await expect(page.locator("#funnel-compare")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a superseded Versions load that fails late leaves the newer one on screen (ieat-app#4518)", async ({ page }) => {
  await stub(page);
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  const dims = { surface: ["app", "web"], app_version: ["1", "2"], lang: [], country: [], acq_source: [], arm: [] };
  const rows = [{ place: "welcome", views: 1, people: 1, reached: 1, answers: 0, backs: 0, rejects: 0, medianMs: null }];
  await page.route((u) => u.pathname === "/admin/api/funnel", async (r) => {
    if (new URL(r.request().url()).searchParams.get("surface") === "app") {
      await held;
      return r.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    }
    return r.fulfill(json({ ...FUNNEL, rows, dimensions: dims, builds: {} }));
  });
  await page.goto("/admin#versions");
  await expect(page.locator("#versions-path .vs-step").first()).toBeVisible();
  for (const surface of ["app", "web"]) await page.locator("#versions-dim-surface").evaluate((el, v) => {
    (el as unknown as { value: string }).value = v;
    el.dispatchEvent(new Event("change"));
  }, surface);
  await expect(page.locator("#versions-path .vs-step").first()).toBeVisible();
  const late = page.waitForResponse((r) => r.status() === 500);
  release();
  await late;
  await expect(page.locator("#versions-path .vs-step").first()).toBeVisible();
});

// ieat-app#3326: payment is the target, so the gap into "Converted to paid" ranks as a worst drop
// like any other — the biggest loss on the page is red, wherever it sits.
test("the gap into paid is red when it is the biggest drop", async ({ page }) => {
  const errors = watchConsole(page);
  await stub(page);
  const row = (place: string, people: number) =>
    ({ place, views: people, people, answers: 0, backs: 0, rejects: 0, medianMs: null });
  await page.route((u) => u.pathname === "/admin/api/funnel", (r) => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({
      ...FUNNEL, sessions: 20, completed: 17,
      paid: { ...FUNNEL.paid, converted: 1 },
      rows: [row("welcome", 20), row("goal", 19), row("summary", 18), row("paywall", 17)],
    }),
  }));
  await page.goto("/admin#funnel");
  const gaps = page.locator("#funnel-path .fp-gap");
  await expect(gaps.last()).toContainText("16 left");
  await expect(gaps.last()).toHaveClass(/fp-big/);
  expect(errors).toEqual([]);
});
