// #708: a photo or a message sent with no connection is KEPT — in IndexedDB, in the order it was
// taken — shown as waiting, and sent when the connection is back, once. And a turn that reached the
// server and lost only its answer is sent again under the same id and answered from the first, so
// the meal is logged once and the analysis charged once.
//
// What is counted is the SERVER's thread and diary, read through the API with this account's own
// session — not what the page draws, which could show one line for two meals.

import { readFileSync } from "node:fs";
import type { ChatHistoryResponse, DayResponse, ProfileResponse } from "@eait/shared/contract";
import type { Page } from "@playwright/test";
import { expect, logMeal, sessionToken, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
const KEPT = "Saved on this device. It goes on its own as soon as it can.";

async function server<T>(page: Page, path: string): Promise<T> {
  const res = await page.request.get(`/api/v1${path}`, { headers: { authorization: `Bearer ${await sessionToken(page)}` } });
  expect(res.status()).toBe(200);
  return await res.json() as T;
}

/** The user's own lines on the server, as `kind: text`. */
async function userLines(page: Page): Promise<string[]> {
  const { entries } = await server<ChatHistoryResponse>(page, "/messages?limit=50");
  return entries.flatMap((e) => (e.role === "user" ? [`${e.kind}:${e.text ?? ""}`] : []));
}

async function photo(page: Page, caption: string) {
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.locator(".compose .box").fill(caption);
  await page.getByRole("button", { name: "Send the photo" }).click();
}

async function say(page: Page, words: string) {
  await page.locator(".compose .box").fill(words);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

// A kept turn's bubble is dimmed; one whose refusal is back carries "held" — `waiting` is the
// still-queued kind only.
const waiting = (page: Page) => page.locator(".thread li.me.pending");

/** Hold the first POST of one route before it reaches the server, then kill it after a reload. */
async function holdFirstPost(page: Page, path: string): Promise<{ requested: Promise<void>; release: () => void }> {
  let release!: () => void;
  let seen!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const requested = new Promise<void>((resolve) => { seen = resolve; });
  let posts = 0;
  await page.route(`**/api/v1/${path}`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    if (posts > 1) return route.fallback();
    seen();
    await gate;
    await route.abort("connectionreset").catch(() => {});
  });
  return { requested, release };
}

test("a text send already on the wire survives a reload, without a second bubble or a kept notice", async ({ inWebApp: page }) => {
  const held = await holdFirstPost(page, "messages");
  await say(page, "how did my week go?");
  await held.requested;
  // The live draw is her ONE busy bubble; nothing is already drawn as a second, queued copy.
  await expect(page.locator(".thread li.me", { hasText: "how did my week go?" })).toHaveCount(1);
  await expect(page.locator(".notice", { hasText: KEPT })).toHaveCount(0);

  await page.reload();
  held.release();
  await expect.poll(() => userLines(page)).toEqual(["text:how did my week go?"]);
  await expect(page.locator(".thread li.me", { hasText: "how did my week go?" })).toHaveCount(1);
  await expect(page.locator(".thread li.them", { hasText: "Demo answer" })).toHaveCount(1);
  await expect(page.locator(".compose .box")).toHaveValue("");
});

test("a send with no answer is tried twice in all — the live attempt and one drain, not more", async ({ inWebApp: page }) => {
  let posts = 0;
  await page.route("**/api/v1/messages", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    return route.abort("connectionreset");
  });
  // Counted AT THE NETWORK LAYER and only from the press: the load's own reads are over by then.
  let profiles = 0;
  page.on("request", (r) => { if (r.method() === "GET" && /\/api\/v1\/profile$/.test(r.url())) profiles += 1; });
  await say(page, "how did my week go?");
  // Live attempt, then the kept turn's one drain. A flush provoked by the send's own end would
  // queue a second drain behind the first and post a third time (#1486).
  await expect.poll(() => posts, { timeout: 10000 }).toBe(2);
  await page.waitForTimeout(3000);
  expect(posts).toBe(2);
  // One /profile read in all: the send's own tail flush, the one drain that must run. A flush the
  // lift listener provokes while every entry is still a live send returns before its read (#1486).
  expect(profiles).toBe(1);
});

test("a send on another screen goes live beside one still on the wire, not into its queue", async ({ inWebApp: page }) => {
  const held = await holdFirstPost(page, "messages");
  await say(page, "how did my week go?");
  await held.requested;

  // The chat turn is still out when the log's photo send starts: it is its OWN live send, with the
  // result screen its answer draws — not a kept turn joining the queue behind the chat's.
  await page.goto("/#/log");
  await expect(page.getByRole("heading", { name: "A photo of the meal" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator(".card")).toContainText("kcal", { timeout: 10000 });
  expect(page.url()).toContain("#/log");
  held.release();
});

test("a new photo send already on the wire survives a reload", async ({ inWebApp: page }) => {
  const held = await holdFirstPost(page, "meals/photo");
  await photo(page, "lunch through a reload");
  await held.requested;
  await expect(page.locator(".thread li.me", { hasText: "lunch through a reload" })).toHaveCount(1);

  await page.reload();
  held.release();
  await expect.poll(async () => (await server<DayResponse>(page, "/diary/day")).meals.length).toBe(1);
  expect(await userLines(page)).toEqual(["photo:lunch through a reload"]);
  await expect(page.locator(".thread li.me", { hasText: "lunch through a reload" })).toHaveCount(1);
});

test("a reload after the server already took the photo id still leaves one meal and one thread turn", async ({ inWebApp: page }) => {
  // The server cannot tell WHICH request first carried an id. This first upload is the turn it
  // already took; the browser's in-flight send below is the same turn, interrupted by the reload.
  const id = crypto.randomUUID();
  await page.evaluate((fixed) => { crypto.randomUUID = () => fixed as ReturnType<Crypto["randomUUID"]>; }, id);
  const first = await page.request.post("/api/v1/meals/photo", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
    multipart: {
      photo: { name: "m.png", mimeType: "image/png", buffer: readFileSync(FIXTURE) },
      caption: "lunch the server already took", clientId: id, capturedAt: new Date().toISOString(),
    },
  });
  expect(first.status()).toBe(200);

  const held = await holdFirstPost(page, "meals/photo");
  await photo(page, "lunch the server already took");
  await held.requested;
  await page.reload();
  held.release();

  await expect.poll(() => userLines(page)).toEqual(["photo:lunch the server already took"]);
  expect((await server<DayResponse>(page, "/diary/day")).meals).toHaveLength(1);
  await expect(page.locator(".thread li.me", { hasText: "lunch the server already took" })).toHaveCount(1);
  // A photo's answer is its meal card inside HER one bubble, not a separate coach line.
  await expect(page.locator(".thread li.me", { hasText: "lunch the server already took" }).locator(".card")).toHaveCount(1);
});

test("a photo and a message sent offline wait in the thread, and go once, in order, when the connection is back", async ({ inWebApp: page }) => {
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.context().setOffline(true);

  await photo(page, "offline lunch");
  await expect(page.locator(".notice")).toHaveText(KEPT);
  // Not an error, and not "nothing was logged": the photo is kept and says it is waiting.
  await expect(waiting(page)).toHaveCount(1);
  await expect(page.locator(".compose .box")).toHaveValue("");
  await say(page, "and a coffee with milk");
  await expect(waiting(page)).toHaveCount(2);
  await expect(waiting(page).first()).toContainText("offline lunch");

  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/(meals\/photo|messages)$/.test(r.url())) posts.push(new URL(r.url()).pathname); });
  await page.context().setOffline(false);

  await expect(waiting(page)).toHaveCount(0);
  await expect(page.locator(".thread")).toContainText("offline lunch");
  // The message was a described meal: its estimate is offered, like a live one.
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  expect(posts).toEqual(["/api/v1/meals/photo", "/api/v1/messages"]);
  expect(await userLines(page)).toEqual(["photo:offline lunch", "text:and a coffee with milk"]);
  expect((await server<DayResponse>(page, "/diary/day")).meals).toHaveLength(1);
});

test("a message whose answer was lost after the server ran it is sent again, and answered once", async ({ inWebApp: page }) => {
  let posts = 0;
  await page.route("**/api/v1/messages", async (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    // The first one REACHES the server and runs to the end; only its answer never arrives.
    if (++posts === 1) { await r.fetch(); await r.abort("connectionreset"); return; }
    await r.fallback();
  });
  await say(page, "two boiled eggs");
  await expect(page.getByRole("button", { name: "Log it" })).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  expect(posts).toBe(2);
  expect(await userLines(page)).toEqual(["text:two boiled eggs"]);
});

test("a photo the server already logged under its id is not logged again when the page sends it", async ({ inWebApp: page }) => {
  // NOT `route.fetch()`, which is what the message above uses: Playwright hands a route only the
  // first few hundred bytes of a file-backed multipart body, so the photo would arrive unreadable.
  // The server cannot tell who sent the first attempt, so this test sends it — under the id the page
  // is about to use — and the page's own attempt is then the re-send of a turn whose answer it never had.
  const id = crypto.randomUUID();
  await page.evaluate((fixed) => { crypto.randomUUID = () => fixed as ReturnType<Crypto["randomUUID"]>; }, id);
  const first = await page.request.post("/api/v1/meals/photo", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
    multipart: {
      photo: { name: "m.png", mimeType: "image/png", buffer: readFileSync(FIXTURE) },
      caption: "one lunch, once", clientId: id, capturedAt: new Date().toISOString(),
    },
  });
  expect(first.status()).toBe(200);

  // Sent turns are counted AT THE NETWORK LAYER, not inside a route — a request can slip past
  // interception entirely (the resend once reached the server and was answered while a route-side
  // counter stayed at 1 — the flake this spec died to, #326). The dead first attempt is the
  // browser's own offline for the same reason: no interception can miss it.
  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/meals\/photo$/.test(r.url())) posts.push(new URL(r.url()).pathname); });
  await page.context().setOffline(true);
  await photo(page, "one lunch, once");
  // Kept is the gate for going back online: the attempt is dead and queued, never still leaving.
  await expect(waiting(page)).toHaveCount(1);
  await page.context().setOffline(false);

  await expect(page.locator(".thread")).toContainText("kcal");
  await expect(waiting(page)).toHaveCount(0);
  expect(posts).toEqual(["/api/v1/meals/photo", "/api/v1/meals/photo"]);
  expect(await userLines(page)).toEqual(["photo:one lunch, once"]);
  expect((await server<DayResponse>(page, "/diary/day")).meals).toHaveLength(1);
});

test("what is kept survives a reload, and goes when the page has a session again", async ({ inWebApp: page }) => {
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.context().setOffline(true);
  await say(page, "how did my week go?");
  await expect(waiting(page)).toHaveCount(1);

  // Online, but the message route still refuses to answer: the page reloads with the turn unsent.
  await page.route("**/api/v1/messages", (r) => (r.request().method() === "POST" ? r.abort("connectionreset") : r.fallback()));
  await page.context().setOffline(false);
  await page.reload();
  await expect(waiting(page)).toHaveCount(1);
  await expect(waiting(page)).toContainText("how did my week go?");

  await page.unroute("**/api/v1/messages");
  await page.reload();
  // Polled on the SERVER: straight after a reload "no line is waiting" is also true of a page that
  // has not drawn anything yet.
  await expect.poll(() => userLines(page)).toEqual(["text:how did my week go?"]);
  await expect(page.locator(".thread")).toContainText("how did my week go?");
  await expect(waiting(page)).toHaveCount(0);
});

test("a refusal that comes back when the queue drains is worded against the kept turn, which steps aside (#2686)", async ({ inWebApp: page }) => {
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.context().setOffline(true);
  await say(page, "a banana");
  await say(page, "and an apple");
  await expect(waiting(page)).toHaveCount(2);

  let refused = true;
  await page.route("**/api/v1/messages", (r) => (r.request().method() === "POST" && refused && (r.request().postData() ?? "").includes("a banana")
    ? r.fulfill({ status: 402, contentType: "application/json", body: JSON.stringify({ error: "subscription-required" }) })
    : r.fallback()));
  await page.context().setOffline(false);

  const banana = page.locator(".thread li.me", { hasText: "Logging meals needs a subscription" });
  await expect(banana).toContainText("Logging meals needs a subscription. Start your free trial to carry on.");
  await expect(page.locator(".thread li.me.refused", { hasText: "a banana" })).toHaveCount(1);
  // Held, not retried on its own — and the turn behind it is not stopped by it: the apple goes.
  await expect(waiting(page)).toHaveCount(0);
  await expect(banana.getByRole("button", { name: "Resend" })).toBeVisible();
  // With only a held turn left, a turn said now goes now rather than joining a queue.
  await say(page, "and some toast");
  await expect(waiting(page)).toHaveCount(0);
  // The toast's turn is still out, and `takeTurn` disables every control until it lands (#3130):
  // a Resend tapped now is a disabled button, and the banana would never go.
  await expect.poll(() => userLines(page)).toContain("text:and some toast");
  await expect(banana.getByRole("button", { name: "Resend" })).toBeEnabled();

  refused = false;
  // force: the kept line is still rising, and the outbox's redraw swaps the node under the click.
  await banana.getByRole("button", { name: "Resend" }).click({ force: true });
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Resend" })).toHaveCount(0);
  // The held banana stepped aside, so its resend lands after the turns that went on without it.
  await expect.poll(() => userLines(page)).toEqual(["text:and an apple", "text:and some toast", "text:a banana"]);
});

test("a kept turn can be discarded, and nothing is sent for it", async ({ inWebApp: page }) => {
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.context().setOffline(true);
  await say(page, "a pear");
  await expect(waiting(page)).toHaveCount(1);
  await page.route("**/api/v1/messages", (r) => (r.request().method() === "POST"
    ? r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ error: "cap-exceeded", scope: "global" }) })
    : r.fallback()));
  await page.context().setOffline(false);
  // The refusal is Gabie's line under the kept bubble; Discard sits beside it.
  const discard = page.getByRole("button", { name: "Delete" });
  await expect(discard).toBeVisible();
  await page.unroute("**/api/v1/messages");
  await discard.click();
  await expect(page.locator(".thread li.me.refused", { hasText: "a pear" })).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect(page.locator(".thread li", { hasText: "a pear" })).toHaveCount(0);
  expect(await userLines(page)).toEqual([]);
});

test("signing out takes the kept turns with it", async ({ inWebApp: page }) => {
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.context().setOffline(true);
  await photo(page, "not for the next person");
  await expect(waiting(page)).toHaveCount(1);
  await page.context().setOffline(false);
  await page.route("**/api/v1/meals/photo", (r) => r.abort("connectionreset"));
  // Sign out lives on You since #52 — the kept turns are cleared wherever the control sits.
  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/start$/);
  await expect(page.getByRole("link", { name: /already have an account/i })).toBeVisible();
  // A string, because this file is typechecked without the DOM: the browser is where it runs.
  const kept = await page.evaluate<number>(`new Promise((resolve, reject) => {
    const open = indexedDB.open("eait", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("outbox");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction("outbox").objectStore("outbox").get("entries");
      req.onsuccess = () => resolve((req.result || []).length);
      req.onerror = () => reject(req.error);
    };
  })`);
  expect(kept).toBe(0);
});

test("an answer that lands while another screen is up is in the thread Chat opens offline", async ({ inWebApp: page }) => {
  // Forced shape of the flaky "chat opens offline" red: the send's round trip is held until Home
  // is up, so the answer and the discard of the kept copy both happen with Chat unmounted.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let seen!: () => void;
  const requested = new Promise<void>((resolve) => { seen = resolve; });
  let posts = 0;
  await page.route("**/api/v1/messages", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    if (posts > 1) return route.fallback();
    seen();
    await gate;
    return route.fallback();
  });
  await logMeal(page);
  await page.reload();
  await expect(page.locator(".thread li").first()).toBeVisible();
  await say(page, "how did my week go?");
  await requested;
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeAttached();
  // The refresh the answer triggers IS the fix: the turn is in the remembered thread before its
  // kept copy goes. Waiting for it is not test timing — offline before it lands measures nothing.
  const refreshed = page.waitForResponse((r) => r.url().includes("/api/v1/messages") && r.request().method() === "GET" && r.status() === 200);
  release();
  await expect.poll(() => userLines(page)).toContain("text:how did my week go?");
  await refreshed;
  // And its one copy is gone: the turn is in the thread once, never both there and held. Polled:
  // the refresh's response landing and the discard behind it are not one moment.
  await expect.poll(async () => page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open("eait", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction("outbox").objectStore("outbox").get("entries");
      req.onsuccess = () => resolve((req.result || []).length);
      req.onerror = () => reject(req.error);
    };
  })`)).toBe(0);
  await page.context().setOffline(true);
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect(page.locator(".thread")).toContainText("how did my week go?");
});

test("an answer the drain replays while another screen is up is in the thread Chat opens offline", async ({ inWebApp: page }) => {
  // The drain's shape of the same gap: the turn is KEPT offline, the connection comes back while
  // Home is up, and the replay's answer lands with Chat unmounted — its kept copy already gone.
  await logMeal(page);
  await page.reload();
  await expect(page.locator(".thread li").first()).toBeVisible();
  await page.context().setOffline(true);
  await say(page, "a slice of rye bread");
  await expect(waiting(page)).toHaveCount(1);
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeAttached();
  // Back online the drain replays it; the refresh the answer triggers IS the fix, so wait for it.
  const refreshed = page.waitForResponse((r) => r.url().includes("/api/v1/messages") && r.request().method() === "GET" && r.status() === 200);
  await page.context().setOffline(false);
  await expect.poll(() => userLines(page)).toContain("text:a slice of rye bread");
  await refreshed;
  await page.context().setOffline(true);
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect(page.locator(".thread")).toContainText("a slice of rye bread");
});

test("a thread read that never answers does not hold the answer back", async ({ inWebApp: page }) => {
  // The read behind an answered send is a TAIL, not a part of the send: hung, it must not hold the
  // result screen, the controls or the next send (#327's shape, one door down). Only the FIRST read
  // after arming hangs — a draw's later read must still answer, or nothing after this is measured.
  await expect(page.locator(".compose .box")).toBeVisible();
  let hung = false;
  await page.route((url) => url.pathname === "/api/v1/messages", async (route) => {
    if (route.request().method() !== "GET" || hung) return route.fallback();
    hung = true;
    await new Promise<void>(() => {});
  });
  await page.goto("/#/log");
  await expect(page.getByRole("heading", { name: "A photo of the meal" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Analyse" }).click();
  // The result is the proof the send returned without waiting for the read: hung, it draws anyway.
  await expect(page.locator(".card")).toContainText("kcal", { timeout: 10000 });
  expect(page.url()).toContain("#/log");
  // And the composer answers again: a typed turn in Chat goes out while the read still hangs.
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.locator(".compose .box")).toBeVisible();
  await say(page, "still listening?");
  await expect.poll(() => userLines(page)).toContain("text:still listening?");
});

test("a thread page that lands late does not remove a newer line", async ({ inWebApp: page }) => {
  // Two reads of the thread answer out of order: the older one's page is STALE — fetched before
  // the second turn landed — and applying it over the newer one would take the turn out of the
  // thread Chat remembers. A photo on #/log is the first turn: the tail behind its answer is then
  // the ONLY thread read on the wire, so the held one is never a draw a composer waits for. Its
  // content is fetched at once (before the second turn exists) and fulfilled LATE.
  await expect(page.locator(".compose .box")).toBeVisible();
  type Held = { fulfill: () => Promise<void>; fetched: Promise<void> };
  let held: Held | null = null;
  let capturing = false;
  await page.route((url) => url.pathname === "/api/v1/messages", async (route) => {
    if (route.request().method() !== "GET" || capturing) return route.fallback();
    capturing = true;
    const response = await route.fetch();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let fetched!: () => void;
    const isFetched = new Promise<void>((resolve) => { fetched = resolve; });
    held = { fetched: isFetched, fulfill: async () => { release(); } };
    fetched();
    await gate;
    await route.fulfill({ response });
  });
  await page.goto("/#/log");
  await expect(page.getByRole("heading", { name: "A photo of the meal" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Analyse" }).click();
  await expect(page.locator(".card")).toContainText("kcal", { timeout: 10000 });
  await held!.fetched;
  // The second turn, in Chat: its own reads answer fresh, and one of them MUST apply before the
  // stale page lands — the inversion is what the order inside readThread refuses.
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.locator(".compose .box")).toBeVisible();
  const fresh = page.waitForResponse((r) => r.url().includes("/api/v1/messages") && r.request().method() === "GET" && r.status() === 200);
  await say(page, "beta after alpha");
  await expect.poll(() => userLines(page)).toContain("text:beta after alpha");
  await fresh;
  await page.waitForTimeout(250);
  await held!.fulfill();
  await page.waitForTimeout(150);
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeAttached();
  await page.context().setOffline(true);
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect(page.locator(".thread")).toContainText("beta after alpha");
});

test("the chat opens offline, from another tab, with what it last had and a composer that keeps", async ({ inWebApp: page }) => {
  // Round 1 of #708's review: the first draw rethrew its failed read, so Chat was an error screen
  // offline unless it was already open.
  // A meal first: with none logged, the Home tap below lands on the first-meal flow (#42). The
  // thread then holds that turn's lines too, so the counts below are read RELATIVE to it — and the
  // reload is because the chat drew before the seeded turn landed.
  await logMeal(page);
  await page.reload();
  await expect(page.locator(".thread li").first()).toBeVisible();
  const before = await page.locator(".thread li.me").count();
  await say(page, "how did my week go?");
  await expect(page.locator(".thread li.me")).toHaveCount(before + 1);
  await page.getByRole("link", { name: "Home" }).click();
  // The board's h1 is "Home", visually hidden — the draw being up is what proves the tab landed.
  await expect(page.getByRole("heading", { name: "Home" })).toBeAttached();
  await page.context().setOffline(true);
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect(page.locator(".thread")).toContainText("how did my week go?");
  await say(page, "a slice of rye bread");
  await expect(waiting(page)).toHaveCount(1);
  await page.context().setOffline(false);
  await expect(waiting(page)).toHaveCount(0);
  expect((await userLines(page)).slice(-2)).toEqual(["text:how did my week go?", "text:a slice of rye bread"]);
});

test("a kept turn of an account that is no longer signed in here is not kept for the next one", async ({ page }, testInfo) => {
  const { signIn, onboardFast } = await import("./fixtures.ts");
  await signIn(page, `pw-a-${testInfo.testId}-${Date.now()}`);
  await onboardFast(page);
  await page.addInitScript("delete window.SpeechRecognition; delete window.webkitSpeechRecognition;");
  await page.goto("/#/chat");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  // Before the photo, not just before going online: offline emulation reaches chromium's network
  // service asynchronously, and under load the first send can slip out before it engages while its
  // answer is eaten — the server then has a meal the client kept. The abort makes "no answer" deterministic.
  await page.route("**/api/v1/meals/photo", (r) => r.abort("connectionreset"));
  await page.context().setOffline(true);
  await photo(page, "somebody else's lunch");
  await expect(waiting(page)).toHaveCount(1);
  const tokenA = await sessionToken(page);
  await page.context().setOffline(false);
  // The browser closes without Sign out: the session ends, and another person signs in here.
  await page.context().clearCookies();
  await signIn(page, `pw-b-${testInfo.testId}-${Date.now()}`);
  await onboardFast(page);
  await page.goto("/#/chat");
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect.poll(() => page.evaluate<number>(`new Promise((resolve, reject) => {
    const open = indexedDB.open("eait", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("outbox");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction("outbox").objectStore("outbox").get("entries");
      req.onsuccess = () => resolve((req.result || []).length);
      req.onerror = () => reject(req.error);
    };
  })`)).toBe(0);
  await expect(page.getByText("somebody else's lunch")).toHaveCount(0);
  // Discarded, not sent: A's diary has no meal.
  const dayA = await page.request.get("/api/v1/diary/day", { headers: { authorization: `Bearer ${tokenA}` } });
  expect(((await dayA.json()) as DayResponse).meals).toHaveLength(0);
});

test("a turn said while kept ones still wait joins their end, so the server gets them in order", async ({ inWebApp: page }) => {
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await page.context().setOffline(true);
  await say(page, "a bowl of porridge");
  await expect(waiting(page)).toHaveCount(1);
  // Back online, but the kept turn cannot get through yet (the server is restarting, say). Only IT is
  // refused: a live coffee would get through, so a coffee POST while the porridge waits is the bug.
  let porridge: string | undefined;
  const early: string[] = [];
  let blocked = true;
  await page.route("**/api/v1/messages", async (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    const key = await r.request().headerValue("idempotency-key");
    porridge ??= key ?? undefined;
    if (key === porridge && blocked) return r.abort("connectionreset");
    if (blocked) early.push(key ?? "");
    return r.fallback();
  });
  await page.context().setOffline(false);
  await expect.poll(() => porridge).toBeDefined();
  await say(page, "and a coffee");
  await expect(waiting(page)).toHaveCount(2);
  expect(early).toEqual([]);
  blocked = false;
  await page.reload();
  await expect.poll(() => userLines(page)).toEqual(["text:a bowl of porridge", "text:and a coffee"]);
});

