// The web APPLICATION's chat (#493) — the SPA at `/`, not `/start/chat`. W7 (#94) drew it
// Register P: the thread column, Calodex's say lines, the proposal card, the coach bar, the
// kept turns' dimmed photo with Send again — all of it under the shared composer.
//
// It only read the thread until this: no photo picker, no text box, no send. These drive its
// composer the way a person does, on the SPA's own origin, which reaches the API through the same
// forward the edge makes in production.
//
// What the demo server cannot be made to do on demand — spend a sample or a day, expire a proposal,
// drop a connection — is answered at the network, in the shape the server uses: an HTTP status
// for what a route refuses before the engine runs, and the LAST LINE of the stream for what the
// engine refuses on the photo route, whose 200 went out with the first byte. What is under test
// there is what the page does with the answer, not the cap behind it.
import type { Page, Route } from "@playwright/test";
import type { DayResponse, ProfileResponse } from "@eait/shared/contract";
import { REAL_MODEL, expect, logMeal, sessionToken, test, resendFailed } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
/** The empty thread's prompt — `composerAsk`; a populated one reads `composerThread`. */
const ASK = "What did you eat?";

test("first open draws Calodex's greeting and the three starters, in the struggles' order", async ({ inWebApp: page }) => {
  // An empty stored thread is the boards' `chat-empty`: the greeting, with no name and no face.
  await expect(page.locator(".thread .gname")).toHaveCount(0);
  await expect(page.locator(".thread")).toContainText("Tell me what you ate, or ask me anything.");
  await expect(page.locator(".thread .eait")).toHaveCount(0);
  const starters = page.locator(".opts .opt .ot");
  await expect(starters).toHaveText([
    "How's my week going?", "What's a lighter swap for dinner?", "Am I getting enough protein?",
  ]);
  // Each row carries its struggle's icon — the boards' pairing, named rather than "an icon" (#158).
  const icons = page.locator(".opts .opt .ico:not(.chv)");
  await expect(icons).toHaveClass([/i-consistency/, /i-habits/, /i-protein/]);
});

test("the starters follow the account's picks, its own first", async ({ inWebApp: page }) => {
  await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}`, "content-type": "application/json" },
    data: { barriers: ["too_long", "no_idea"] },
  });
  await page.reload();
  await expect(page.locator(".opts .opt .ot")).toHaveText([
    "How's my week going?", "What should I eat tonight?", "What's a lighter swap for dinner?",
  ]);
});

test("a starter tapped is sent as the words, and the card is gone once the thread has lines", async ({ inWebApp: page }) => {
  await page.locator(".opts .opt", { hasText: "week" }).click();
  await expect(page.locator(".thread li.me")).toContainText("How's my week going?");
  // The stored thread is no longer empty, so the starters' card does not come back.
  await expect(page.locator(".opts")).toHaveCount(0);
});

test("a photograph logs a meal, with its caption in the thread", async ({ inWebApp: page }) => {
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByPlaceholder(ASK).fill("lunch at the desk");
  const sent = page.waitForRequest((r) => r.url().endsWith("/meals/photo"));
  await page.getByRole("button", { name: "Send the photo" }).click();
  // THE STREAM, as the phone asks for it: a blank line every few seconds keeps every hop between the
  // browser and the server from calling a silent turn dead. (Bun's own 10 s idle cut is not that hop
  // for this route on Bun 1.4.0: it cuts a request with no body to read, not a POST whose body was
  // read. Measured 2026-09-10, #508.)
  expect((await sent).headers()["accept"]).toContain("application/x-ndjson");
  if (REAL_MODEL) {
    // A synthetic fixture is not food, and the real analyzer says so: the refusal, in words.
    await expect(page.locator("#app")).toContainText(/kcal|did not look like food/);
    return;
  }
  await expect(page.locator(".thread")).toContainText("lunch at the desk");
  await expect(page.locator(".thread")).toContainText("kcal");
});

test("Send stays disabled while its own turn is out", async ({ inWebApp: page }) => {
  const words = page.locator(".compose .box");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await page.route("**/api/v1/messages", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    // Held open: the turn stays out for the whole assertion.
  });
  await words.fill("two boiled eggs");
  await send.click();
  await expect(words).toHaveValue("");
  await expect(send).toBeDisabled();
});

test("a meal in words is proposed first, and Log it puts it in the thread", async ({ inWebApp: page }) => {
  // The box, not its placeholder: the prompt text itself changes once a line is in the thread.
  const words = page.locator(".compose .box");
  await words.fill("two boiled eggs and a slice of rye bread");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // Confirm-first: a meal nobody photographed is one we inferred. The boards' card leads with
  // "Logging to today, look right?" and answers No / Log it.
  await expect(page.locator(".prop")).toContainText("Logging to today, look right?");
  // The card carries its own numbers — the name, the d22 kcal, the dots.
  await expect(page.locator(".prop .card")).toContainText("kcal");
  await expect(page.getByRole("button", { name: "No" })).toBeVisible();
  await expect(words).toHaveValue("");
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(0);
  // The card, by its own shape — name, the d22 kcal, and the verdict dots under the hairline.
  await expect(page.locator(".thread li.me .card")).toContainText("kcal");
  await expect(page.locator(".thread li.me .card .vs")).toBeVisible();
  // And it LANDED: Today reads one meal, carrying the server's own verdicts (#158).
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const logged = ((await day.json()) as DayResponse).meals;
  expect(logged).toHaveLength(1);
  expect(logged[0]!.verdicts?.weight).toBeTruthy();
});

test("a proposal's No resolves the card and logs nothing", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "No" })).toBeVisible();
  await page.getByRole("button", { name: "No" }).click();
  await expect(page.locator(".prop")).toHaveCount(0);
  // Nothing was logged: no meal card in the thread, and the day — the server's own answer, not
  // the drawn one — stays empty.
  await expect(page.locator(".thread li.me .card")).toHaveCount(0);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  expect(((await day.json()) as DayResponse).meals).toHaveLength(0);
});

test("a question is answered by Calodex, in a bubble with no face", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("how did my week go?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const answer = page.locator(".thread li.them", { hasText: "Demo answer" });
  await expect(answer).toBeVisible();
  await expect(answer.locator(".say")).toBeVisible();
  await expect(answer.locator(".eait")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(0);
});

test("the protein question draws the day's bar from the server, a week question draws none", async ({ inWebApp: page }) => {
  // The demo coach names the nutrient; the engine fills the figures — the bar shows the profile's
  // protein target against the day's eaten total, and no other answer carries one.
  await logMeal(page);
  const res = await page.request.get("/api/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const { targets } = await res.json() as ProfileResponse;
  const dayRes = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const { totals } = await dayRes.json() as DayResponse;
  // The open screen's own draw may have read `/messages` before the seed landed (#239): re-open
  // the chat the way a returning account arrives, and the pic line is the thread saying it has
  // the meal — which is also what makes the box read `composerThread`, not the ask.
  await page.reload();
  await expect(page.locator(".thread li.me.pic")).toHaveCount(1);
  await page.getByPlaceholder("Tell me what you ate, or ask").fill("Am I getting enough protein?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const bar = page.locator(".thread .mb");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("Protein");
  await expect(bar).toContainText(`of ${targets.protein_g}`);
  // The fill is the day's own share — eaten/target, drawn, never a shape that merely exists:
  // a number over target reads true but never overflows the track.
  const fillStyle = await page.locator(".mb .bar i").getAttribute("style");
  const drawn = parseFloat(fillStyle!.match(/width:\s*([\d.]+)%/)![1]!);
  const expected = Math.min(100, (totals.protein_g / targets.protein_g) * 100);
  expect(Math.abs(drawn - expected)).toBeLessThan(0.6);
  await page.getByPlaceholder("Tell me what you ate, or ask").fill("how did my week go?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.them", { hasText: "Demo answer" }).last()).toBeVisible();
  // The bar is the LIVE answer's own (`focus` is live-only, like `suggestions` — the stored line
  // keeps the sentence): a newer answer retires it, and a week answer draws none of its own.
  await expect(page.locator(".thread .mb")).toHaveCount(0);
});

test("'should I eat this?' right after a photo names the logged dish, never 'send the photo' (#3309)", async ({ inWebApp: page }) => {
  // The reported thread: a paid user photographed a plate, asked four minutes later "Should i
  // eat this meal?", and was told "I do not have that plate" — the coach had no referent for
  // "this". The card or offer the thread last showed is now handed over as the referent.
  test.skip(REAL_MODEL, "a synthetic fixture is not food to a real analyzer");
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const dishes = ((await day.json()) as DayResponse).meals[0]!.items.map((i) => i.name);
  expect(dishes.length).toBeGreaterThan(0);
  // Re-open the chat the way a returning account arrives: the open draw may have read the
  // thread before the photo landed, and the pic line is the thread saying it has the meal.
  await page.reload();
  await expect(page.locator(".thread li.me.pic")).toHaveCount(1);
  await page.getByPlaceholder("Tell me what you ate, or ask").fill("should I eat this?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const answer = page.locator(".thread li.them", { hasText: "Demo answer" }).last();
  await expect(answer).toBeVisible();
  // A dish from the card is named — "this" resolved — and none of the refusal phrases return.
  const names = new RegExp(dishes.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"));
  await expect(answer).toContainText(names);
  await expect(answer).not.toContainText(/do not have|send (me |the )?(a |the )?photo/i);
});

test("a file that is not a JPEG, PNG or WebP is refused in words, out loud", async ({ inWebApp: page }) => {
  // What an iPhone's library hands a browser. `accept=` on the input transcodes nothing.
  await page.locator('input[type="file"]').setInputFiles({
    name: "IMG_0001.HEIC", mimeType: "image/heic", buffer: Buffer.from("not a jpeg, png or webp"),
  });
  // Said at the pick, by name; there is nothing to send.
  // An alert, so a screen reader says it: a refusal only the sighted can see is silence to the rest.
  await expect(page.getByRole("alert")).toHaveText("IMG_0001.HEIC: That file is not a photo this can read. JPEG, PNG or WebP.");
  await expect(page.locator(".tray .thumb.bad")).toHaveText("HEIC");
});

test("more photos than one meal takes are refused before anything is sent", async ({ inWebApp: page }) => {
  // The number the SERVER reports, never one compiled into this spec or the page.
  const res = await page.request.get("/api/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const { limits } = await res.json() as ProfileResponse;
  let posted = 0;
  page.on("request", (r) => { if (r.url().endsWith("/meals/photo")) posted++; });
  await page.locator('input[type="file"]').setInputFiles(Array(limits.maxPhotosPerMeal + 1).fill(FIXTURE));
  // The photos that fit wait in the tray; the one over is named at the pick.
  await expect(page.getByRole("alert")).toHaveText(`fixture-meal.png: Only ${limits.maxPhotosPerMeal} photos at a time. Send these first.`);
  await expect(page.locator(".tray .thumb:not(.bad)")).toHaveCount(limits.maxPhotosPerMeal);
  expect(posted).toBe(0);
});

test("a spent day, refused in the stream, is a sentence and logs nothing", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/meals/photo", (r) => r.fulfill({
    status: 200, contentType: "application/x-ndjson",
    body: `\n${JSON.stringify({ kind: "cap-exceeded", scope: "user" })}\n`,
  }));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByPlaceholder(ASK).fill("second lunch");
  await page.getByRole("button", { name: "Send the photo" }).click();
  // LOG_COPY's wording since #231 — the same refusal the phone would read.
  await expect(page.locator(".notice")).toHaveText("Your daily allowance is spent. It resets at midnight — chat still works.");
  // Refused: kept on her bubble (#1520), so the field is free.
  await expect(page.getByPlaceholder(ASK)).toHaveValue("");
});

test("a spent sample says where to subscribe, and keeps the words", async ({ inWebApp: page }) => {
  // A browser has no RevenueCat sheet, so the 402 is words of its own.
  await page.route("**/api/v1/messages", (r) => r.request().method() !== "POST" ? r.fallback() : r.fulfill({
    status: 402, contentType: "application/json", body: JSON.stringify({ error: "subscription-required" }),
  }));
  const words = page.getByPlaceholder(ASK);
  await words.fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".notice")).toHaveText(
    "Logging meals needs a subscription. Start your free trial to carry on.",
  );
  await expect(words).toHaveValue("");
});

// calodex#1212: the engine's own failure used to arrive as the stream's last line and be read as
// a finished answer — her words went with the busy bubble and nothing said why. A streamed refusal
// is now thrown the way the JSON path's is: the turn stays on screen, held with its reason.
test("a failed question stays on screen, held with its reason, and offers Resend", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/messages", (r) => r.request().method() !== "POST" ? r.fallback() : r.fulfill({
    status: 200, contentType: "application/x-ndjson",
    body: `\n${JSON.stringify({ kind: "analysis-failed" })}\n`,
  }));
  const words = page.getByPlaceholder(ASK);
  await words.fill("is butter ok?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const held = page.locator(".thread li.me.failed", { hasText: "is butter ok?" });
  await expect(held).toBeVisible();
  await expect(held.locator(".bang")).toBeVisible();
  // And her field is free — the words live on the held line, not back in the box.
  await expect(words).toHaveValue("");
});

test("a proposal the server no longer holds stops offering Log it", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  await page.route("**/api/v1/meals/pending/*/confirm", (r) => r.fulfill({
    status: 410, contentType: "application/json", body: JSON.stringify({ error: "expired" }),
  }));
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.locator(".notice")).toHaveText("That one is no longer being held. Say it again.");
  // Every further press would be another 410: a dead button is worse than none.
  await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(0);
});

test("a held proposal survives a reload, and Log it still logs it (#530)", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  // The page's memory is gone; the server holds the proposal until it expires.
  await page.reload();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(0);
  await expect(page.locator(".thread li.me .card")).toContainText("kcal");
});

test("an offer for an earlier day names that day, not today", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".prop")).toContainText("Logging to today, look right?");
  // The same offer, as one typed on an earlier day comes back: a held line is answered later.
  await page.route("**/api/v1/meals/pending*", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { proposals: { date: string }[] };
    await route.fulfill({ response: res, json: { ...body, proposals: body.proposals.map((p) => ({ ...p, date: "2026-01-05" })) } });
  });
  await page.reload();
  await expect(page.locator(".prop")).toContainText("Logging to Monday 5 January — look right?");
});

test("dropping a proposal the server no longer holds is what was asked, and says nothing", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "No" })).toBeVisible();
  await page.route("**/api/v1/meals/pending/*/cancel", (r) => r.fulfill({
    status: 410, contentType: "application/json", body: JSON.stringify({ error: "expired" }),
  }));
  await page.getByRole("button", { name: "No" }).click();
  await expect(page.getByRole("button", { name: "No" })).toHaveCount(0);
  // Nothing is logged, which is the outcome they asked for; "say it again" would be the wrong advice.
  await expect(page.locator(".notice")).toBeHidden();
});

test("a turn whose answer never arrived keeps the photo and offers Send again", async ({ inWebApp: page }) => {
  // The connection went with the turn still running: the server may have logged it. Since #708 the
  // page keeps the photo — dimmed, under Calodex's "Couldn't reach Calodex." with the resend beside it.
  await page.route("**/api/v1/meals/photo", (r) => r.abort("connectionreset"));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".notice")).toHaveText(KEPT);
  await expect(page.locator(".thread li.me.pending")).toHaveCount(1);
  await expect(page.locator(".thread li.me.pending .hero")).toBeVisible();
  await expect(page.locator(".thread li.me.pending")).toContainText("Waiting to send");
});

test("Send again re-sends the kept photo, and the meal is logged exactly once", async ({ inWebApp: page }) => {
  // The connection died before the server ever saw it — never `r.fetch()` on a file-backed
  // multipart (Playwright truncates the body; the count-asserting spec in app-offline says why).
  // The route stays and falls through rather than `unroute`ing: an unroute that lands while a
  // request is mid-interception leaves it neither continued nor aborted — the page's fetch never
  // settles, and the drain behind it waits forever (the `li.me.dim` stuck at 1 this spec
  // intermittently died to, #266).
  let posts = 0;
  await page.route("**/api/v1/meals/photo", (r) => (++posts <= 2 ? r.abort("connectionreset") : r.fallback()));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".thread li.me.pending")).toHaveCount(1);
  // A kept turn goes again on its own the moment it is kept — the second refusal is that retry
  // landing, not this press. Wait for it, or Send again's own send can be the one still refused.
  await expect.poll(() => posts).toBe(2);
  // force: the kept line is still rising when it can be pressed, and the outbox's own redraw
  // swaps the node under the click — the tap is the point, the stagger is decoration.
  // Pending re-sends on its own (#1520): the drain's own trigger, not a button.
  await page.evaluate("dispatchEvent(new Event(\"online\"))");
  await expect(page.locator(".thread li.me.pending")).toHaveCount(0);
  await expect(page.locator(".thread li.me .card")).toContainText("kcal");
  await expect(page.locator(".thread li.me .card")).toHaveCount(1);
});

test("a thread that cannot be loaded says so, and Try again asks again", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/messages?*", (r) => r.fulfill({
    status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal" }),
  }));
  await page.reload();
  await expect(page.locator(".chatfail")).toBeVisible();
  await expect(page.locator(".chatfail")).toContainText("Couldn't load the conversation.");
  await expect(page.locator(".chatfail .gname")).toHaveCount(0);
  await page.unroute("**/api/v1/messages?*");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".chatfail")).toHaveCount(0);
  await expect(page.locator(".thread")).toContainText("Tell me what you ate, or ask me anything.");
});

test("an account the server holds no profile for still gets its chat", async ({ inWebApp: page }) => {
  // The thread and the composer need no profile. The photo checks read the limits off it, and
  // without one they step aside: the server is their authority either way.
  await page.route("**/api/v1/profile", (r) => r.fulfill({
    status: 403, contentType: "application/json", body: JSON.stringify({ error: "not-onboarded" }),
  }));
  await page.reload();
  await expect(page.getByPlaceholder(ASK)).toBeVisible();
});

const MAYBE_LANDED = "No answer came back, and it may still have gone through. Reload to check before sending it again.";
const KEPT = "Saved on this device. It goes on its own as soon as it can.";

test("a Log it whose answer never arrived keeps the card, because pressing it again is safe", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  // The confirm REACHES the server and logs the meal; only its answer is lost on the way back.
  await page.route("**/api/v1/meals/pending/*/confirm", async (r) => { await r.fetch(); await r.abort("connectionreset"); });
  await page.getByRole("button", { name: "Log it" }).click();
  // "Reload to check" would wipe the card, which lives only in this page, and describing the meal
  // again is a second paid analysis. A repeated confirm is answered with the meal it already logged.
  await expect(page.locator(".notice")).toHaveText("No answer came back. Press Log it again: it cannot log the meal twice.");
  await page.unroute("**/api/v1/meals/pending/*/confirm");
  await page.getByRole("button", { name: "Log it" }).click();
  // Pressed twice, logged once, and nothing left to say.
  await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(0);
  await expect(page.locator(".thread li.me .card")).toContainText("kcal");
  await expect(page.locator(".notice")).toBeHidden();
});

test("a Log it after the session ended reaches the front door's sign-in, not 'press it again'", async ({ inWebApp: page }) => {
  await page.getByPlaceholder(ASK).fill("a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  // Signed out everywhere from another tab: every token revoked, and the cookie with them — so the
  // API answers 401 and the re-mint finds no session. The confirm itself is the 401 here; clearing
  // the jar is what makes the re-mint's answer the real one rather than a state no server can have.
  await page.route("**/api/v1/meals/pending/*/confirm", (r) => r.fulfill({
    status: 401, contentType: "application/json", body: JSON.stringify({ error: "unauthenticated" }),
  }));
  await page.context().clearCookies();
  await page.getByRole("button", { name: "Log it" }).click();
  await expect(page).toHaveURL(/\/start$/);
  await expect(page.getByRole("link", { name: /already have an account/i })).toBeVisible();
});

test("#/chat?focus= pins the meal over the field, and the words sent from there correct it", async ({ inWebApp: page }) => {
  // W5's logged card and W6's "…" both hand a mealId here.
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const mealId = ((await day.json()) as DayResponse).meals[0]!.id;
  await page.goto(`/#/chat?focus=${mealId}`);
  const pin = page.locator(".chat .pin");
  await expect(pin).toContainText("kcal");
  await expect(page.getByPlaceholder("Say what was wrong")).toBeVisible();
  // A send is a CORRECTION — the body names the meal it corrects, and the pin goes with the words.
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/messages"));
  await page.getByPlaceholder("Say what was wrong").fill("half that");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({ focusMealId: mealId });
  await expect(page.locator(".thread li.me", { hasText: "half that" })).toBeVisible();
  await expect(pin).toBeHidden();
  await expect(page).toHaveURL(/#\/chat$/);
});

test("focused correction stays locked across Enter, starter, and search", async ({ inWebApp: page }) => {
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const mealId = ((await day.json()) as DayResponse).meals[0]!.id;
  await page.goto(`/#/meal/${mealId}`);

  // Hold the queue request so the update remains in this tab while Chat opens in focus mode.
  let releaseUpdate!: () => void;
  const heldUpdate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  await page.route("**/api/v1/meals/update/queue", async (route) => {
    await heldUpdate;
    await route.fallback();
  });
  // An empty history draws the starter buttons, another path to sendText outside the composer.
  await page.route("**/api/v1/messages?*", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ entries: [], before: null }),
  }));
  try {
    await page.locator(".mdetail .ib").last().click();
    const queued = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/meals/update/queue"));
    await page.locator(".mpopup").getByText("Re-read the photo").click();
    await queued;
    await page.evaluate((id) => { Reflect.get(globalThis, "location").hash = `#/chat?focus=${id}`; }, mealId);

    const words = page.getByPlaceholder("This meal is updating");
    await expect(words).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await words.fill("half that");
    let posts = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/messages")) posts++;
    });
    await words.press("Enter");
    await expect(words).toHaveValue("half that");
    await expect(page.locator(".thread li.me", { hasText: "half that" })).toHaveCount(0);
    expect(posts).toBe(0);

    const starter = page.locator(".opts .opt").first();
    await expect(starter).toBeVisible();
    const starterText = await starter.locator(".ot").innerText();
    await starter.click();
    await expect(page.locator(".thread li.me", { hasText: starterText })).toHaveCount(0);
    expect(posts).toBe(0);

    await words.fill("");
    await expect(words.locator("..")).not.toHaveClass(/\bon\b/);
    await page.locator(".cp-log").click();
    await page.getByRole("menuitem", { name: "Search" }).click();
    const search = page.getByRole("dialog", { name: "Search" }).getByRole("searchbox");
    await search.fill("half a bowl");
    await expect(page.locator(".fs-tell")).toBeDisabled();
    await search.press("Enter");
    await expect(search).toBeVisible();
    await expect(words).toHaveValue("");
    expect(posts).toBe(0);
  } finally {
    releaseUpdate();
  }
});

/** A correction to the newest logged meal, typed on a dead connection: kept, not sent. `posts` counts what reaches the server after. */
async function keepCorrection(page: Page) {
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const mealId = ((await day.json()) as DayResponse).meals[0]!.id;
  const net = { offline: true, refused: 0, posted: [] as string[] };
  await page.route("**/api/v1/messages", (route) => {
    if (net.offline) { net.refused++; return route.abort("connectionreset"); }
    net.posted.push((route.request().postDataJSON() as { text: string }).text);
    return route.fallback();
  });
  await page.goto(`/#/chat?focus=${mealId}`);
  await page.getByPlaceholder("Say what was wrong").fill("half that");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.me.pending", { hasText: "half that" })).toBeVisible();
  // A kept turn goes again on its own at once: let that drain be refused too, or it lands later.
  await expect.poll(() => net.refused).toBe(2);
  return { mealId, net };
}

/** The meal pinned again, to read its lock: a correction's send takes the pin with it. */
const pinAgain = (page: Page, mealId: string) =>
  page.evaluate((id) => { Reflect.get(globalThis, "location").hash = `#/chat?focus=${id}`; }, mealId);

/** Starts "Re-read the photo" from the meal's page, then returns to the focused chat. */
async function reread(page: Page, mealId: string) {
  await page.evaluate((id) => { Reflect.get(globalThis, "location").hash = `#/meal/${id}`; }, mealId);
  await page.locator(".mdetail .ib").last().click();
  const queued = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/meals/update/queue"));
  await page.locator(".mpopup").getByText("Re-read the photo").click();
  await queued;
  await page.evaluate((id) => { Reflect.get(globalThis, "location").hash = `#/chat?focus=${id}`; }, mealId);
  await expect(page.getByPlaceholder("This meal is updating")).toBeVisible();
}

test("a kept correction waits while its meal updates, then goes", async ({ inWebApp: page }) => {
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const mealId = ((await day.json()) as DayResponse).meals[0]!.id;
  // Kept by a dead connection, then refused on the drain: the line that offers Resend.
  let tries = 0;
  let posts = 0;
  await page.route("**/api/v1/messages", (route) => {
    tries++;
    if (tries === 1) return route.abort("connectionreset");
    if (tries === 2) return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "analysis-failed" }) });
    posts++;
    return route.fallback();
  });
  await page.goto(`/#/chat?focus=${mealId}`);
  await page.getByPlaceholder("Say what was wrong").fill("half that");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const failed = page.locator(".thread li.me.failed");
  await expect(failed.first().locator(".bang")).toBeVisible();

  let releaseUpdate!: () => void;
  const heldUpdate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  await page.route("**/api/v1/meals/update/queue", async (route) => {
    await heldUpdate;
    await route.fallback();
  });
  try {
    await page.evaluate((id) => { Reflect.get(globalThis, "location").hash = `#/meal/${id}`; }, mealId);
    await page.locator(".mdetail .ib").last().click();
    const queued = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/meals/update/queue"));
    await page.locator(".mpopup").getByText("Re-read the photo").click();
    await queued;
    await page.evaluate((id) => { Reflect.get(globalThis, "location").hash = `#/chat?focus=${id}`; }, mealId);
    await expect(page.getByPlaceholder("This meal is updating")).toBeVisible();

    await resendFailed(failed);
    await page.evaluate("dispatchEvent(new Event(\"online\"))");
    // Kept and waiting — the line, not the clock, proves the drain ran and held back.
    await expect(page.locator(".thread li.me.pending", { hasText: "half that" })).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toBe(0);
  } finally {
    releaseUpdate();
  }
  await expect(page.getByPlaceholder("This meal is updating")).toHaveCount(0);
  // The update ending sends it: no `online`, and no wait for the 30 s interval.
  await expect.poll(() => posts).toBe(1);
});

test("Resend of a timed-out proposal waits while its meal updates, and keeps the proposal", async ({ inWebApp: page }) => {
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const mealId = ((await day.json()) as DayResponse).meals[0]!.id;
  await page.route("**/api/v1/meals/pending", (r) => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ proposals: [{
      kind: "proposed", pendingId: "p1", date: "2026-09-27",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      analysis: { isFood: true, kcal: 214, protein_g: 9, carbs_g: 34, fat_g: 5, satfat_g: 3,
        fiber_g: 2, sugar_g: 12, sodium_mg: 80,
        items: [{ name: "banana", grams: 100, confidence: "high" }], verdicts: {}, score: null },
      verdictLabels: [], verdictInline: "",
    }] }),
  }));
  // Her words with nothing under them: the line the timed-out proposal turns into a failed send.
  await page.route("**/api/v1/messages?*", (r) => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ entries: [{ id: "u1", ts: new Date().toISOString(), role: "user", kind: "text", text: "a banana", pendingId: "p1" }], before: null }),
  }));
  let releaseUpdate!: () => void;
  const heldUpdate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  await page.route("**/api/v1/meals/update/queue", async (route) => {
    await heldUpdate;
    await route.fallback();
  });
  // Reload so the pending read-back goes through the route, then start the update in this tab.
  await page.goto(`/#/meal/${mealId}`);
  await page.reload();
  try {
    await page.locator(".mdetail .ib").last().click();
    const queued = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/meals/update/queue"));
    await page.locator(".mpopup").getByText("Re-read the photo").click();
    await queued;
    const chat = `#/chat?focus=${mealId}`;
    await page.evaluate((hash) => { Reflect.get(globalThis, "location").hash = hash; }, chat);
    await expect(page.getByPlaceholder("This meal is updating")).toBeVisible();

    let posts = 0;
    page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/messages")) posts++; });
    const offer = page.getByRole("button", { name: "Resend · Delete" });
    await expect(offer).toBeVisible();
    await resendFailed(page.locator(".thread li.me.failed"));
    // The update ends and draws the thread again. Not a re-entry: that reads the proposal back from
    // the server and would hide a dropped one. Still held, so the line still offers Delete.
    releaseUpdate();
    await expect(page.getByPlaceholder("This meal is updating")).toHaveCount(0);
    await expect(offer).toBeVisible();
    expect(posts).toBe(0);
  } finally {
    releaseUpdate();
  }
});

test("back online, a kept correction waits for an update this tab did not start", async ({ inWebApp: page }) => {
  const { mealId, net } = await keepCorrection(page);

  // Meanwhile another device started an update of this meal, and it is still running.
  const running = { kind: "running", jobId: "j1", step: 1, line: "", items: [], update: { kind: "reread", mealId, steps: 3 } };
  await page.route("**/api/v1/jobs?*", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ jobs: [{ jobId: "j1", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: running }] }),
  }));
  await page.route("**/api/v1/meals/photo/queue/j1", () => {}); // never answers: still running
  net.offline = false;
  await page.evaluate("dispatchEvent(new Event(\"online\"))");
  await pinAgain(page, mealId);
  await expect(page.getByPlaceholder("This meal is updating")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(net.posted).toEqual([]);
});

test("an update holds only its own correction, and a failed one releases it", async ({ inWebApp: page }) => {
  const { mealId, net } = await keepCorrection(page);
  let refuse!: () => void;
  const held = new Promise<void>((resolve) => { refuse = resolve; });
  await page.route("**/api/v1/meals/update/queue", async (route) => {
    await held;
    await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "analysis-failed" }) });
  });
  await reread(page, mealId);
  net.offline = false;
  // Words about nothing in particular are not held behind it.
  await page.evaluate("location.hash = '#/chat'");
  await page.locator(".comp textarea, .comp input[type=text]").first().fill("two boiled eggs");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => net.posted).toEqual(["two boiled eggs"]);
  refuse();
  await expect.poll(() => net.posted).toEqual(["two boiled eggs", "half that"]);
});

test("an update that never reached the server does not hold the correction", async ({ inWebApp: page }) => {
  const { mealId, net } = await keepCorrection(page);
  // The connection resets while the browser stays online: no `online` event will ever come.
  await page.route("**/api/v1/meals/update/queue", (route) => route.abort("connectionreset"));
  await reread(page, mealId);
  net.offline = false;
  await page.evaluate("location.hash = '#/chat'");
  await expect.poll(() => net.posted).toEqual(["half that"]);
});

test("a reload reads the running jobs before it sends a kept correction", async ({ inWebApp: page }) => {
  const { mealId, net } = await keepCorrection(page);
  const running = { kind: "running", jobId: "j1", step: 1, line: "", items: [], update: { kind: "reread", mealId, steps: 3 } };
  await page.route("**/api/v1/jobs?*", async (route) => {
    // Slower than the boot's drain would be on its own.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ jobs: [{ jobId: "j1", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: running }] }),
    });
  });
  await page.route("**/api/v1/meals/photo/queue/j1", () => {}); // never answers: still running
  await pinAgain(page, mealId);
  net.offline = false;
  await page.reload();
  await expect(page.getByPlaceholder("This meal is updating")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(net.posted).toEqual([]);
});

/** `/jobs` answering that job `id` is re-reading `mealId`, and a follow of it that never ends. */
async function runningElsewhere(page: Page, mealId: string, id: () => string) {
  const state = () => ({ kind: "running", jobId: id(), step: 1, line: "", items: [], update: { kind: "reread", mealId, steps: 3 } });
  await page.route("**/api/v1/jobs?*", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ jobs: [{ jobId: id(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: state() }] }),
  }));
  await page.route("**/api/v1/meals/photo/queue/*", () => {});
}

test("an update whose answer was lost still holds its correction, and nothing else", async ({ inWebApp: page }) => {
  const { mealId, net } = await keepCorrection(page);
  // The server takes the update; only its answer is lost.
  await page.route("**/api/v1/meals/update/queue", async (route) => {
    const jobId = (route.request().postDataJSON() as { clientId: string }).clientId;
    await runningElsewhere(page, mealId, () => jobId);
    await route.abort("connectionreset");
  });
  await reread(page, mealId);
  net.offline = false;
  await page.evaluate("location.hash = '#/chat'");
  await page.locator(".comp textarea, .comp input[type=text]").first().fill("two boiled eggs");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => net.posted).toEqual(["two boiled eggs"]);
  await page.waitForTimeout(1_000);
  expect(net.posted).toEqual(["two boiled eggs"]);
});

test("a lost answer still holds its correction when the jobs read fails too", async ({ inWebApp: page }) => {
  const { mealId, net } = await keepCorrection(page);
  await page.route("**/api/v1/meals/update/queue", async (route) => {
    await page.route("**/api/v1/jobs?*", (r) => r.fulfill({ status: 502, body: "" }));
    await route.abort("connectionreset");
  });
  await reread(page, mealId);
  net.offline = false;
  await page.evaluate("location.hash = '#/chat'");
  await expect(page.locator(".thread li.me.pending", { hasText: "half that" })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(net.posted).toEqual([]);
});

test("Resend of a held line reads the running jobs first", async ({ inWebApp: page }) => {
  const { mealId, net } = await keepCorrection(page);
  // The drain is refused: the line that offers Resend.
  await page.route("**/api/v1/messages", (route) => route.fulfill({
    status: 400, contentType: "application/json", body: JSON.stringify({ error: "analysis-failed" }),
  }), { times: 1 });
  net.offline = false;
  await page.evaluate("dispatchEvent(new Event(\"online\"))");
  const failed = page.locator(".thread li.me.failed");
  await expect(failed.first().locator(".bang")).toBeVisible();
  await runningElsewhere(page, mealId, () => "j1");
  await resendFailed(failed);
  await pinAgain(page, mealId);
  await expect(page.getByPlaceholder("This meal is updating")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(net.posted).toEqual([]);
});

test("a hung jobs read does not hold the outbox forever", async ({ inWebApp: page }) => {
  const { net } = await keepCorrection(page);
  await page.route("**/api/v1/jobs?*", () => {});
  net.offline = false;
  await page.evaluate("dispatchEvent(new Event(\"online\"))");
  await expect.poll(() => net.posted, { timeout: 20_000 }).toEqual(["half that"]);
});

test("Ask in Chat is disabled while a turn is out", async ({ inWebApp: page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let posts = 0;
  await page.route("**/api/v1/messages", async (route) => {
    posts++;
    await held;
    await route.fallback();
  });
  try {
    await page.getByPlaceholder(ASK).fill("two boiled eggs");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => posts).toBe(1);
    // The + button sits outside what the turn disables, and Search asks Chat through the form.
    await page.locator(".cp-log").click();
    await page.getByRole("menuitem", { name: "Search" }).click();
    const search = page.getByRole("dialog", { name: "Search" }).getByRole("searchbox");
    await search.fill("half a bowl");
    await expect(page.locator(".fs-tell")).toBeDisabled();
    await search.press("Enter");
    await page.waitForTimeout(500);
    expect(posts).toBe(1);
    // Nothing is parked: the sheet stays, and the field is as the turn left it.
    await expect(search).toBeVisible();
    await expect(page.locator(".comp textarea, .comp input[type=text]").first()).toHaveValue("");
  } finally {
    release();
  }
});

/** A kept line with Resend, then a second turn held open and the thread drawn again under it. */
async function redrawnMidTurn(page: Page) {
  let offline = true;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const posted: string[] = [];
  let tries = 0;
  await page.route("**/api/v1/messages", async (route) => {
  if (offline) {
    // Kept by a dead connection, then refused on the drain: the line that offers Resend.
    if (++tries === 1) return route.abort("connectionreset");
    return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "analysis-failed" }) });
  }
  const { text } = route.request().postDataJSON() as { text: string };
  posted.push(text);
  if (text === "two boiled eggs") await held;
  await route.fallback();
  });
  const field = page.locator(".comp textarea, .comp input[type=text]").first();
  await page.getByPlaceholder(ASK).fill("half a banana");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const failed = page.locator(".thread li.me.failed");
  await expect(failed.first().locator(".bang")).toBeVisible();
  offline = false;
  await field.fill("two boiled eggs");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => posted).toEqual(["two boiled eggs"]);
  // Another tab keeps a turn and it goes on the drain: the thread is drawn again mid-turn, with
  // fresh controls the turn never disabled. A PHOTO, because #4650 holds every typed drain behind
  // the live turn — using words here would test the ordering itself rather than the redraw.
  let photoPosts = 0;
  await page.route("**/api/v1/meals/photo", (route) => {
    photoPosts++;
    return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "analysis-failed" }) });
  });
  await page.evaluate(`new Promise((done, fail) => {
    const open = indexedDB.open("eait", 1);
    open.onsuccess = () => {
      const store = open.result.transaction("outbox", "readwrite").objectStore("outbox");
      const read = store.get("entries");
      read.onsuccess = () => {
        const first = read.result[0];
        const photo = new File([new Uint8Array([255, 216, 255, 224])], "kept.jpg", { type: "image/jpeg" });
        store.put([...read.result, { id: crypto.randomUUID(), userId: first.userId, kind: "photo", text: null, photos: [photo], capturedAt: new Date().toISOString() }], "entries").onsuccess = () => done();
      };
      read.onerror = fail;
    };
  })`);
  await page.evaluate("dispatchEvent(new Event(\"online\"))");
  await expect.poll(() => photoPosts).toBe(1);
  const resend = failed.first().locator(".failmenu button", { hasText: "Resend" });
  return { posted, failed, resend, release };
}

test("a send control drawn again mid-turn is drawn disabled", async ({ inWebApp: page }) => {
  const { posted, failed, resend, release } = await redrawnMidTurn(page);
  try {
    await failed.first().locator(".bang").click();
    await expect(resend).toBeVisible();
    await expect(resend).toBeDisabled();
    expect(posted).not.toContain("half a banana");
  } finally {
    release();
  }
});

test("Ask in Chat keeps the draft already in the field", async ({ inWebApp: page }) => {
  const field = page.locator(".comp textarea, .comp input[type=text]").first();
  await field.fill("and a coffee");
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/messages"));
  await page.locator(".cp-log").click();
  await page.getByRole("menuitem", { name: "Search" }).click();
  const search = page.getByRole("dialog", { name: "Search" }).getByRole("searchbox");
  await search.fill("half a bowl");
  await search.press("Enter");
  expect((await sent).postDataJSON()).toMatchObject({ text: "half a bowl" });
  await expect(page.locator(".prop .card")).toBeVisible();
  await expect(field).toHaveValue("and a coffee");
});

/** Opens + → Search and types `q`. */
async function searchFor(page: Page, q: string) {
  await page.locator(".cp-log").click();
  await page.getByRole("menuitem", { name: "Search" }).click();
  const search = page.getByRole("dialog", { name: "Search" }).getByRole("searchbox");
  await search.fill(q);
  return search;
}

test("Ask in Chat comes back when the turn ends, with the sheet still open", async ({ inWebApp: page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/messages", async (route) => { await held; await route.fallback(); });
  try {
    await page.getByPlaceholder(ASK).fill("two boiled eggs");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await searchFor(page, "half a bowl");
    await expect(page.locator(".fs-tell")).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.locator(".fs-tell")).toBeEnabled();
});

test("Ask in Chat leaves attached photos where they are", async ({ inWebApp: page }) => {
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);
  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/(messages|meals\/photo)$/.test(r.url()));
  await (await searchFor(page, "half a bowl")).press("Enter");
  expect((await sent).url()).toMatch(/\/messages$/);
  await expect(page.locator(".prop .card")).toBeVisible();
  await expect(page.locator(".tray .thumb")).toHaveCount(1);
});

/** Her reply whose offer is gone: no card and no answer under it, so it reads as a failed send. */
const unanswered = (page: Page) => page.route("**/api/v1/messages?*", (r) => r.fulfill({
  json: { entries: [{
    id: "u1", seq: 1, ts: new Date().toISOString(), role: "user", kind: "text", text: "a banana", clientId: null, pendingId: "p1",
    quote: { lineId: "coach-1", role: "assistant", text: "Was it cooked in oil?" },
  }], before: null },
}));
const resentBody = async (page: Page) => {
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/messages"));
  await resendFailed(page.locator(".thread li.me.failed"));
  return (await sent).postDataJSON() as unknown;
};

test("Resend of a reply whose offer is gone keeps the quote", async ({ inWebApp: page }) => {
  await unanswered(page);
  await page.reload();
  expect(await resentBody(page)).toMatchObject({ text: "a banana", replyToLineId: "coach-1" });
});

test("Resend of a reply whose offer timed out keeps the quote", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/meals/pending", (r) => r.fulfill({ json: { proposals: [{
    kind: "proposed", pendingId: "p1", date: "2026-09-27", expiresAt: new Date(Date.now() - 60_000).toISOString(),
    analysis: { isFood: true, kcal: 214, protein_g: 9, carbs_g: 34, fat_g: 5, satfat_g: 3, fiber_g: 2, sugar_g: 12, sodium_mg: 80,
      items: [{ name: "banana", grams: 100, confidence: "high" }], verdicts: {}, score: null },
    verdictLabels: [], verdictInline: "",
  }] } }));
  await unanswered(page);
  await page.reload();
  expect(await resentBody(page)).toMatchObject({ text: "a banana", replyToLineId: "coach-1" });
});

test("a proposal past its clock stands with the timed-out line and no offers", async ({ inWebApp: page }) => {
  // `chat-expired`'s draw: the card stays, its buttons are gone, the line says why. The read-back
  // is stubbed to a proposal already past its expiresAt — what the server would answer a reload.
  await page.route("**/api/v1/meals/pending", (r) => r.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ proposals: [{
      kind: "proposed", pendingId: "p1", date: "2026-09-27",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      analysis: { isFood: true, kcal: 214, protein_g: 9, carbs_g: 34, fat_g: 5, satfat_g: 3,
        fiber_g: 2, sugar_g: 12, sodium_mg: 80,
        items: [{ name: "Flat white", grams: 250, confidence: "high" }, { name: "banana", grams: 100, confidence: "high" }],
        verdicts: {}, score: null },
      verdictLabels: [{ tone: "good", label: "Calories on plan" }],
      verdictInline: "Calories on plan",
    }] }),
  }));
  // inWebApp already sits on #/chat — reload so the read-back goes through the route.
  await page.reload();
  await expect(page.locator(".prop .card")).toContainText("Flat white, banana");
  await expect(page.locator(".prop")).toContainText("That one timed out. Describe it again and I'll re-read it.");
  await expect(page.getByRole("button", { name: "Log it", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "No", exact: true })).toHaveCount(0);
});

test("#/chat?focus= sends a picked photo onto that meal's own photos", async ({ inWebApp: page }) => {
  // Angles, not a new turn (#304): the focus sheet's upload attaches to the meal it corrects.
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const mealId = ((await day.json()) as DayResponse).meals[0]!.id;
  await page.goto(`/#/chat?focus=${mealId}`);
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith(`/meals/${mealId}/photos`));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await sent;
});

test("reduced motion: the thread arrives at its end state, nothing still animating", async ({ inWebApp: page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByPlaceholder(ASK).fill("two boiled eggs");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".prop .card")).toBeVisible();
  // With reduce on nothing flies: a new line only fades, shortly, and then every line is fully
  // drawn — no running or pending animation, and the new lines are opaque.
  // Strings, because this file is typechecked without the DOM: the browser is where it runs.
  await expect.poll(() => page.evaluate<number>(
    `document.getAnimations().filter((a) => a.playState !== "finished").length`)).toBe(0);
  const opacity = await page.evaluate<string>(
    `getComputedStyle(document.querySelector(".thread li.me")).opacity`);
  expect(opacity).toBe("1");
});

// Typed words the server holds for an account without access, as the thread draws them.
const WRITTEN = new Date(Date.now() - 2 * 86_400_000).toISOString();
const heldLine = (held: "waiting" | "failed") => ({
  id: "held-1", seq: 1, ts: WRITTEN, role: "user", kind: "text", text: "two boiled eggs", clientId: "c-held", pendingId: null, held,
});

test("a held message that got no answer is a failed send; Resend is one send that names it", async ({ inWebApp: page }) => {
  const quote = { lineId: "coach-1", role: "assistant", text: "Was it cooked in oil?" };
  const line = { ...heldLine("failed"), capturedAt: WRITTEN, focusMealId: "meal-1", focusMealNote: true, quote };
  const bodies: unknown[] = [];
  let deletes = 0;
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries: bodies.length === 0 ? [line] : [], before: null } }));
  await page.route("**/api/v1/messages/held-1", (r) => { deletes++; return r.fulfill({ json: { kind: "deleted" } }); });
  await page.route("**/api/v1/messages", (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    const body = r.request().postDataJSON() as { clientId: string };
    bodies.push(body);
    return r.fulfill({ json: { kind: "held", clientId: body.clientId } });
  });
  await page.reload();
  await resendHeld(page);
  await expect.poll(() => bodies).toEqual([{ text: "two boiled eggs", clientId: "held-1", replacesLineId: "held-1", capturedAt: WRITTEN, focusMealId: "meal-1", focusMealNote: true, replyToLineId: "coach-1", holdUnpaid: true }]);
  expect(deletes).toBe(0);
});

test("a waiting message is a plain line, and its answer appears on the open screen once there is access", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/profile", async (r) => {
    const res = await r.fetch();
    const me = await res.json() as ProfileResponse;
    await r.fulfill({ response: res, json: { ...me, entitlement: { ...me.entitlement, active: true } } });
  });
  let reads = 0;
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { before: null, entries: ++reads < 2 ? [heldLine("waiting")] : [
    { ...heldLine("waiting"), held: undefined },
    { id: "a-1", seq: 2, ts: new Date().toISOString(), role: "assistant", kind: "text", text: "Logged in your thread.", speaker: null },
  ] } }));
  await page.reload();
  const line = page.locator(".thread li.me", { hasText: "two boiled eggs" });
  await expect(line).not.toHaveClass(/failed|refused|pending/);
  await expect(page.locator(".thread")).toContainText("Logged in your thread.", { timeout: 15_000 });
});

for (const [how, fail] of [
  ["gets no answer", (r: Route) => r.abort("connectionreset")],
  ["is refused", (r: Route) => r.fulfill({ status: 429, json: { error: "cap-exceeded", scope: "user" } })],
] as const) {
  test(`Resend of a held message whose new send ${how} keeps the words in the thread`, async ({ inWebApp: page }) => {
    await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries: [heldLine("failed")], before: null } }));
    await page.route("**/api/v1/messages", (r) => (r.request().method() === "POST" ? fail(r) : r.fallback()));
    await page.reload();
    const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/v1/messages"));
    await resendHeld(page);
    await sent;
    await page.waitForTimeout(500);
    await expect(page.locator(".thread li.me", { hasText: "two boiled eggs" })).toHaveCount(1);
    await page.reload();
    await expect(page.locator(".thread li.me", { hasText: "two boiled eggs" })).toHaveCount(1);
  });
}

test("a meal corrected by words and held by the server opens Chat", async ({ inWebApp: page }) => {
  await logMeal(page);
  const bodies: unknown[] = [];
  await page.route("**/api/v1/meals/update/queue", (r) => {
    bodies.push(r.request().postDataJSON());
    return r.fulfill({ status: 202, json: { kind: "held", clientId: (r.request().postDataJSON() as { clientId: string }).clientId } });
  });
  const day = await (await page.request.get("/v1/diary/day", { headers: { authorization: `Bearer ${await sessionToken(page)}` } })).json() as DayResponse;
  const id = day.meals[0]!.id;
  // From Home: closing the dialog goes back here, so only the held answer can open Chat.
  await page.goto("#/");
  await expect(page).toHaveURL(/#\/$/);
  await page.goto(`#/meal/${id}?fix`);
  await page.locator(".mfix .fixfield").fill("the rice was 200g");
  await page.locator(".mfix .cta.p").click();
  await expect(page).toHaveURL(/#\/chat/);
  await expect.poll(() => bodies).toEqual([expect.objectContaining({ kind: "note", text: "the rice was 200g", holdUnpaid: true })]);
});

const heldLines = (page: Page) => page.locator(".thread li.me", { hasText: "two boiled eggs" });

test("Resend with no connection keeps the words once, over a reload, and sends them once after", async ({ inWebApp: page }) => {
  let offline = false;
  const sends: { clientId: string }[] = [];
  await page.route("**/api/v1/messages?**", (r) => offline ? r.abort("internetdisconnected")
    : r.fulfill({ json: { entries: sends.length === 0 ? [heldLine("failed")] : [], before: null } }));
  await page.route("**/api/v1/messages", (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    if (offline) return r.abort("internetdisconnected");
    const body = r.request().postDataJSON() as { clientId: string };
    sends.push(body);
    return r.fulfill({ json: { kind: "held", clientId: body.clientId } });
  });
  await page.reload();
  await expect(heldLines(page)).toHaveCount(1);
  offline = true;
  await resendHeld(page);
  await expect(page.locator(".thread li.me.pending")).toHaveCount(1);
  await expect(heldLines(page)).toHaveCount(1);
  offline = false;
  await page.reload();
  await expect.poll(() => sends.map((b) => b.clientId)).toEqual(["held-1"]);
});

test("a Resend whose answer was lost is asked again under the same id", async ({ inWebApp: page }) => {
  const ids: string[] = [];
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries: [heldLine("failed")], before: null } }));
  await page.route("**/api/v1/messages", (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    const { clientId } = r.request().postDataJSON() as { clientId: string };
    ids.push(clientId);
    return ids.length === 1 ? r.abort("connectionreset") : r.fulfill({ json: { kind: "held", clientId } });
  });
  await page.reload();
  await resendHeld(page);
  await expect.poll(() => ids.length).toBe(1);
  await expect(heldLines(page)).toHaveCount(1);
  await page.evaluate("dispatchEvent(new Event('online'))");
  await expect.poll(() => ids).toEqual(["held-1", "held-1"]);
});

for (const [how, status] of [["goes with its line", 200], ["stays when its line cannot be deleted", 500]] as const) {
  test(`Delete on a refused Resend ${how}`, async ({ inWebApp: page }) => {
    let entries: unknown[] = [heldLine("failed")];
    await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries, before: null } }));
    await page.route("**/api/v1/messages", (r) => r.request().method() === "POST"
      ? r.fulfill({ status: 429, json: { error: "cap-exceeded", scope: "user" } }) : r.fallback());
    await page.route("**/api/v1/messages/held-1", (r) => {
      if (status === 200) entries = [];
      return r.fulfill({ status, json: status === 200 ? { kind: "deleted" } : { error: "internal" } });
    });
    await page.reload();
    await resendHeld(page);
    const kept = page.locator(".thread li.me.refused", { hasText: "two boiled eggs" });
    await expect(kept).toHaveCount(1);
    const asked = page.waitForResponse((res) => res.url().endsWith("/api/v1/messages/held-1"));
    await kept.getByRole("button", { name: "Delete", exact: true }).first().click();
    await asked;
    await page.waitForTimeout(500);
    await expect(heldLines(page)).toHaveCount(status === 200 ? 0 : 1);
    await page.reload();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeAttached();
    await page.waitForTimeout(500);
    await expect(heldLines(page)).toHaveCount(status === 200 ? 0 : 1);
  });
}

const entitle = (page: Page) => page.route("**/api/v1/profile", async (r) => {
  const res = await r.fetch();
  const me = await res.json() as ProfileResponse;
  await r.fulfill({ response: res, json: { ...me, entitlement: { ...me.entitlement, active: true } } });
});

const heldOffer = { held: true, kind: "proposed", pendingId: "p-held", date: "2026-09-27", expiresAt: new Date(Date.now() + 600_000).toISOString(),
  analysis: { isFood: true, kcal: 143, protein_g: 13, carbs_g: 1, fat_g: 10, satfat_g: 3, fiber_g: 0, sugar_g: 1, sodium_mg: 140,
    items: [{ name: "boiled eggs", grams: 100, confidence: "high" }], verdicts: {}, score: null },
  verdictLabels: [], verdictInline: "" };

test("a held meal answered with an offer shows its card on the open screen, not a failed send", async ({ inWebApp: page }) => {
  await entitle(page);
  let reads = 0;
  const offer = heldOffer;
  await page.route("**/api/v1/meals/pending", (r) => r.fulfill({ json: { proposals: reads < 2 ? [] : [offer] } }));
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { before: null, entries:
    [++reads < 2 ? heldLine("waiting") : { ...heldLine("waiting"), held: undefined, pendingId: "p-held" }] } }));
  await page.reload();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".thread li.me.failed")).toHaveCount(0);
});

test("two held messages, an offer and then not food: the offer stands under its own line and the second is a failed send", async ({ inWebApp: page }) => {
  await entitle(page);
  const second = { ...heldLine("waiting"), id: "held-2", seq: 2, text: "half that", clientId: "c-held-2" };
  // The phone's real order: the thread is read just before the first answer, the offers just after.
  let answered = false;
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { before: null, entries: answered
    ? [{ ...heldLine("waiting"), held: undefined, pendingId: "p-held" }, { ...second, held: "failed" }]
    : [heldLine("waiting"), second] } }));
  await page.route("**/api/v1/meals/pending", (r) => { answered = true; return r.fulfill({ json: { proposals: [heldOffer] } }); });
  await page.reload();
  const lines = page.locator(".thread li.me");
  await expect(lines.filter({ hasText: "half that" })).toHaveClass(/failed/, { timeout: 15_000 });
  await expect(lines.filter({ hasText: "half that" }).locator(".bang")).toBeVisible();
  const underFirst = async () => {
    await expect(lines.filter({ hasText: "two boiled eggs" }).getByRole("button", { name: "Log it" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(1);
  };
  await underFirst();
  await page.reload();
  await underFirst();
});

const resendHeld = (page: Page) => resendFailed(page.locator(".thread li.me.failed"));

test("Resend with no profile read deletes nothing", async ({ inWebApp: page }) => {
  let deletes = 0;
  let sends = 0;
  await page.route("**/api/v1/messages", (r) => { if (r.request().method() === "POST") sends++; return r.fallback(); });
  await page.route("**/api/v1/profile", (r) => r.fulfill({ status: 500, json: { error: "internal" } }));
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries: [heldLine("failed")], before: null } }));
  await page.route("**/api/v1/messages/held-1", (r) => { deletes++; return r.fulfill({ json: { kind: "deleted" } }); });
  await page.reload();
  await resendHeld(page);
  await expect(page.getByRole("alert")).not.toBeEmpty();
  expect(deletes).toBe(0);
  expect(sends).toBe(0);
});

test("reading a thread that has not changed does not redraw it", async ({ inWebApp: page }) => {
  await entitle(page);
  let reads = 0;
  await page.route("**/api/v1/messages?**", (r) => { reads++; return r.fulfill({ json: { entries: [heldLine("waiting")], before: null } }); });
  await page.reload();
  await expect(heldLines(page)).toHaveCount(1);
  await page.evaluate("document.querySelector('.thread li.me').dataset.kept = '1'");
  const seen = reads;
  await expect.poll(() => reads, { timeout: 15_000 }).toBeGreaterThan(seen + 1);
  await expect(page.locator(".thread li.me[data-kept]")).toHaveCount(1);
});

test("a thread read that answers after a newer one is not drawn over it", async ({ inWebApp: page }) => {
  await entitle(page);
  const waiting = { ...heldLine("waiting"), id: "held-2", seq: 2, text: "a banana", clientId: "c-2" };
  let entries: unknown[] = [heldLine("failed"), waiting];
  let slow = false;
  let release = (): void => {};
  let stuck = (): void => {};
  const released = new Promise<void>((done) => { release = done; });
  const asked = new Promise<void>((done) => { stuck = done; });
  await page.route("**/api/v1/messages?**", async (r) => {
    const now = entries;
    if (slow) { slow = false; stuck(); await released; }
    await r.fulfill({ json: { entries: now, before: null } });
  });
  await page.route("**/api/v1/messages/held-1", (r) => { entries = [waiting]; return r.fulfill({ json: { kind: "deleted" } }); });
  await page.reload();
  await expect(heldLines(page)).toHaveCount(1);
  slow = true;
  await asked;
  await page.locator(".thread li.me.failed .bang").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(heldLines(page)).toHaveCount(0);
  release();
  await page.waitForTimeout(500);
  // Counted once, not waited for: the next read would take the line away again.
  expect(await heldLines(page).count()).toBe(0);
});

const answeredLine = (id: string, seq: number) => ({ ...heldLine("waiting"), id, seq, text: "a banana", clientId: `c-${id}`, held: undefined, pendingId: "p-held" });
const waitingLine = { ...heldLine("waiting"), id: "held-2", seq: 2, text: "a banana", clientId: "c-held-2" };

test("an offers read that outlives a newer draw does not paint its older thread", async ({ inWebApp: page }) => {
  await entitle(page);
  let entries: unknown[] = [heldLine("failed"), waitingLine];
  let slow = false;
  let release = (): void => {};
  let stuck = (): void => {};
  const released = new Promise<void>((done) => { release = done; });
  const asked = new Promise<void>((done) => { stuck = done; });
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries, before: null } }));
  await page.route("**/api/v1/meals/pending", async (r) => {
    if (slow) { slow = false; stuck(); await released; }
    await r.fulfill({ json: { proposals: [] } });
  });
  await page.route("**/api/v1/messages/held-1", (r) => { entries = [answeredLine("held-2", 2)]; return r.fulfill({ json: { kind: "deleted" } }); });
  await page.reload();
  await expect(heldLines(page)).toHaveCount(1);
  slow = true;
  entries = [heldLine("failed"), answeredLine("held-2", 2)];
  await asked;
  await page.locator(".thread li.me.failed .bang").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(heldLines(page)).toHaveCount(0);
  release();
  await page.waitForTimeout(500);
  expect(await heldLines(page).count()).toBe(0);
});

test("an offers read that fails leaves the answered line plain and is tried again", async ({ inWebApp: page }) => {
  await entitle(page);
  let entries: unknown[] = [waitingLine];
  let failing = true;
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries, before: null } }));
  await page.route("**/api/v1/meals/pending", (r) => failing
    ? r.fulfill({ status: 500, json: { error: "internal" } })
    : r.fulfill({ json: { proposals: entries[0] === waitingLine ? [] : [heldOffer] } }));
  await page.reload();
  const line = page.locator(".thread li.me", { hasText: "a banana" });
  await expect(line).toHaveCount(1);
  const refused = page.waitForResponse((res) => res.url().endsWith("/meals/pending"));
  entries = [answeredLine("held-2", 2)];
  await refused;
  await page.waitForTimeout(500);
  expect(await page.locator(".thread li.me.failed").count()).toBe(0);
  failing = false;
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible({ timeout: 15_000 });
});

test("two held offers each stand under their own line, and each is logged by itself", async ({ inWebApp: page }) => {
  const second = { ...heldOffer, pendingId: "p-two" };
  let proposals: unknown[] = [heldOffer, second];
  const confirmed: string[] = [];
  await page.route("**/api/v1/meals/pending", (r) => r.fulfill({ json: { proposals } }));
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { before: null, entries: [
    { ...answeredLine("held-2", 2), text: "a banana" },
    { ...answeredLine("held-3", 3), text: "an apple", pendingId: "p-two" },
  ] } }));
  await page.route("**/api/v1/meals/pending/*/confirm", (r) => {
    confirmed.push(r.request().url().split("/").at(-2)!);
    proposals = [second];
    return r.fulfill({ json: { kind: "expired" } });
  });
  await page.reload();
  const first = page.locator(".thread li.me", { hasText: "a banana" });
  const other = page.locator(".thread li.me", { hasText: "an apple" });
  await expect(first.getByRole("button", { name: "Log it" })).toHaveCount(1);
  await expect(other.getByRole("button", { name: "Log it" })).toHaveCount(1);
  await expect(page.locator(".thread li.me.failed")).toHaveCount(0);
  await first.getByRole("button", { name: "Log it" }).click();
  await expect.poll(() => confirmed).toEqual(["p-held"]);
  await expect(first.getByRole("button", { name: "Log it" })).toHaveCount(0);
  await expect(other.getByRole("button", { name: "Log it" })).toHaveCount(1);
});

const cancels = (page: Page) => {
  const asked: string[] = [];
  return { asked, watch: page.route("**/api/v1/meals/pending/*/cancel", (r) => { asked.push(r.request().url().split("/").at(-2)!); return r.fulfill({ json: { kind: "cancelled" } }); }) };
};
const proposedAnswer = (pendingId: string) => ({ ...heldOffer, held: undefined, pendingId });

test("a new meal typed after Home read a held offer does not cancel it", async ({ inWebApp: page }) => {
  // Past the first meal: before it, Home draws no offer card.
  await logMeal(page);
  const { asked, watch } = cancels(page);
  await watch;
  await page.route("**/api/v1/meals/pending", (r) => r.fulfill({ json: { proposals: [heldOffer] } }));
  await page.route("**/api/v1/messages", (r) => r.request().method() === "POST" ? r.fulfill({ json: proposedAnswer("p-new") }) : r.fallback());
  await page.goto("/#/");
  await page.reload();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  // Home hides its composer while a card is up; the offer it read stays the page's one in Chat.
  await page.evaluate("location.hash = '#/chat'");
  await page.locator(".comp textarea, .comp input[type=text]").first().fill("a banana");
  const answered = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith("/api/v1/messages"));
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await answered;
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);
});

test("a held offer corrected by words is still not cancelled by the next meal", async ({ inWebApp: page }) => {
  const { asked, watch } = cancels(page);
  await watch;
  const answers = [proposedAnswer("p-held"), proposedAnswer("p-new")];
  await page.route("**/api/v1/meals/pending", (r) => r.fulfill({ json: { proposals: [heldOffer] } }));
  await page.route("**/api/v1/messages", (r) => r.request().method() === "POST" ? r.fulfill({ json: answers.shift() }) : r.fallback());
  await page.reload();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  for (const text of ["half that", "a banana"]) {
    const answered = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith("/api/v1/messages"));
    await page.locator(".comp textarea, .comp input[type=text]").first().fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await answered;
    await page.waitForTimeout(500);
  }
  expect(asked).toEqual([]);
});

test("No on a held offer takes its card at once, though the offers cannot be read", async ({ inWebApp: page }) => {
  const { watch } = cancels(page);
  await watch;
  let failing = false;
  await page.route("**/api/v1/meals/pending", (r) => failing ? r.fulfill({ status: 500, json: { error: "internal" } }) : r.fulfill({ json: { proposals: [heldOffer] } }));
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { before: null, entries: [answeredLine("held-2", 2)] } }));
  await page.reload();
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  failing = true;
  await page.getByRole("button", { name: "No", exact: true }).click();
  await page.waitForTimeout(800);
  await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(0);
});

test("a resent correction whose meal is gone says so on the line", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/messages?**", (r) => r.fulfill({ json: { entries: [{ ...heldLine("failed"), focusMealId: "gone", focusMealNote: true }], before: null } }));
  await page.route("**/api/v1/messages", (r) => r.request().method() === "POST" ? r.fulfill({ json: { kind: "target-gone", on: "correction" } }) : r.fallback());
  await page.reload();
  await resendHeld(page);
  await expect(page.locator(".thread li.me", { hasText: "two boiled eggs" })).toContainText("There is no meal open here to change.");
});

test("a failed question stays above the next question and its answer", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/messages", (route) => route.fulfill({
    status: 200, contentType: "application/x-ndjson",
    body: `\n${JSON.stringify({ kind: "analysis-failed" })}\n`,
  }), { times: 1 });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await page.getByPlaceholder(ASK).fill("is butter ok?");
  await send.click();
  await expect(page.locator(".thread li.failed")).toBeVisible();
  await page.locator(".compose .box").fill("how did my week go?");
  await send.click();
  const rows = page.locator(".thread > li:not(.sug, .day)");
  await expect(rows).toHaveText([/is butter ok\?/, /how did my week go\?/, /\S+/]);
  await expect(rows.nth(2).locator(".say")).toBeVisible();
});

test("a kept question stands between standalone meal cards", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/messages", (route) => route.fulfill({
    contentType: "application/x-ndjson", body: '\n{"kind":"analysis-failed"}\n',
  }), { times: 1 });
  await page.getByPlaceholder(ASK).fill("is butter ok?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.failed")).toBeVisible();

  const entries = [-1, 1, 2].map((day, seq) => ({
    id: String(seq), seq, ts: new Date(Date.now() + day * 86_400_000).toISOString(),
    role: "assistant", kind: "meal", event: "logged", mealId: null, meal: null, speaker: null,
  }));
  await page.route("**/api/v1/messages?**", (route) => route.fulfill({ json: { entries, before: null } }));
  await page.reload();
  await expect(page.locator(".thread > li:not(.day)")).toHaveClass([/mealb/, /failed/, /mealb/, /mealb/]);
});

test("an offer stands under the words that asked for it: after a question, after a reload, and logged", async ({ inWebApp: page }) => {
  const send = page.getByRole("button", { name: "Send", exact: true });
  await page.getByPlaceholder(ASK).fill("two boiled eggs");
  await send.click();
  const meal = page.locator(".thread > li.me", { hasText: "two boiled eggs" });
  await expect(meal.getByRole("button", { name: "Log it" })).toBeVisible();

  await page.locator(".compose .box").fill("how did my week go?");
  await send.click();
  await expect(page.locator(".thread li.them", { hasText: "Demo answer" })).toBeVisible();
  const seated = async () => {
    await expect(meal.getByRole("button", { name: "Log it" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(1);
    await expect(page.locator(".thread > li:not(.sug, .day)").first()).toContainText("two boiled eggs");
  };
  await seated();
  await page.reload();
  await seated();

  // Logged from there, the meal's card takes the offer's place.
  await meal.getByRole("button", { name: "Log it" }).click();
  await expect(meal.locator(".card")).toBeVisible();
  await expect(page.getByRole("button", { name: "Log it" })).toHaveCount(0);
  await expect(page.locator(".thread .card")).toHaveCount(1);
  await page.reload();
  await expect(meal.locator(".card")).toBeVisible();
  await expect(page.locator(".thread .card")).toHaveCount(1);
  // A coach line between the words and their card is not a "No".
  await expect(meal).not.toHaveClass(/refused/);
});
