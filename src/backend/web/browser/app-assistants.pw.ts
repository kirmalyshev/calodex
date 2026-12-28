// The AI assistants card in web Settings (#1180), boards phone/you-mcp*.html: first above the rows, one Copy link
// button, each connected assistant under it, Disconnect in the panel. The server's answers are stubbed: a real
// connection needs an assistant's own sign-in, which `api/mcp.test.ts` covers.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const URL_ = "https://calodex.app/mcp";
const claude = { id: "c1", name: "Claude", host: "claude.ai", connectedAt: "2026-12-01T09:00:00Z", lastUsedAt: new Date().toISOString() };
const chatgpt = { id: "c2", name: "ChatGPT", host: "chatgpt.com", connectedAt: "2026-12-01T09:00:00Z", lastUsedAt: "2026-01-18T09:00:00Z" };

async function open(page: Page, answer: { url: string | null; connections: unknown[] } | null) {
  await page.route("**/api/v1/connections", (r) => answer === null
    ? r.fulfill({ status: 404, json: { error: "not-found" } })
    : r.fulfill({ json: answer }));
  await page.goto("/#/you/settings");
  await page.reload();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  return page.getByRole("region", { name: "AI assistants" });
}

test("no card while the server has the feature off", async ({ inWebApp: page }) => {
  await expect(await open(page, null)).toHaveCount(0);
});

test("Copy link copies the server's address and says where it goes", async ({ inWebApp: page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const card = await open(page, { url: URL_, connections: [] });
  await expect(card).toContainText("Ask about your meals, or log them, from Claude or another AI assistant.");
  const rows = page.locator(".you .urows").first();
  expect((await card.boundingBox())!.y).toBeLessThan((await rows.boundingBox())!.y);
  // In the page before it speaks, or a screen reader may not read it out.
  await expect(card.locator("[role=status]:not([hidden])")).toBeEmpty();
  await card.getByRole("button", { name: "Copy link" }).click();
  await expect(card.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect(card).toContainText("Paste it where your assistant adds connectors.");
  expect(await page.evaluate("navigator.clipboard.readText()")).toBe(URL_);
});

test("a copy that fails says so", async ({ inWebApp: page }) => {
  const card = await open(page, { url: URL_, connections: [] });
  // Refused by the browser, then no clipboard at all.
  for (const clipboard of [`({ writeText: () => Promise.reject(new Error("denied")) })`, "undefined"]) {
    await page.evaluate(`Object.defineProperty(navigator, "clipboard", { configurable: true, value: ${clipboard} })`);
    await card.getByRole("button", { name: "Copy link" }).click();
    await expect(card.getByRole("status")).toHaveText("Something went wrong. Try again.");
    await page.reload();
  }
});

test("Settings draws when the connections never answer", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/connections", () => {});
  await page.goto("/#/you/settings");
  await page.reload();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByRole("region", { name: "AI assistants" })).toHaveCount(0);
});

test("an assistant's panel disconnects it at once", async ({ inWebApp: page }) => {
  const answer = { url: URL_, connections: [claude, chatgpt] };
  const card = await open(page, answer);
  await expect(card).toContainText("Used today");
  await expect(card).toContainText("Used 18 Jan");
  let deleted = 0;
  await page.route("**/api/v1/connections/c1", (r) => {
    expect(r.request().method()).toBe("DELETE");
    deleted++;
    answer.connections = [chatgpt];
    return r.fulfill({ status: 204 });
  });
  await card.getByRole("button", { name: /^Claude/ }).click();
  const panel = page.getByRole("dialog", { name: "Claude" });
  await expect(panel).toContainText("What it has already read stays with it.");
  // The kit's secondary button outranks a plain red rule in a card, so the ink is measured.
  expect(await page.evaluate("getComputedStyle(document.querySelector('.panel .asoff')).color")).toBe(
    await page.evaluate("(() => { const p = document.createElement('i'); p.style.color = 'var(--bad)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()"));
  await panel.getByRole("button", { name: "Disconnect" }).click();
  await expect(panel).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Claude/ })).toHaveCount(0);
  // The row that had the focus is gone: the next one takes it, and after the last the button.
  await expect(card.getByRole("button", { name: /^ChatGPT/ })).toBeFocused();
  expect(deleted).toBe(1);
  await page.route("**/api/v1/connections/c2", (r) => r.fulfill({ status: 404, json: { error: "not-found" } }));
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "ChatGPT" }).getByRole("button", { name: "Disconnect" }).click();
  await expect(card.getByRole("button", { name: "Copy link" })).toBeFocused();
});

test("a disconnect that fails says so and keeps the assistant", async ({ inWebApp: page }) => {
  const card = await open(page, { url: URL_, connections: [claude] });
  await page.route("**/api/v1/connections/c1", (r) => r.fulfill({ status: 500, json: { error: "internal" } }));
  await card.getByRole("button", { name: /^Claude/ }).click();
  const panel = page.getByRole("dialog", { name: "Claude" });
  await panel.getByRole("button", { name: "Disconnect" }).click();
  await expect(panel.getByRole("alert")).not.toBeEmpty();
  await expect(panel.getByRole("button", { name: "Disconnect" })).toBeEnabled();
});

// A DELETE held until the test answers it, so the panel can be closed first (#1249).
async function holdDeletes(page: Page) {
  const held: Route[] = [];
  await page.route("**/api/v1/connections/*", (r) => { held.push(r); });
  return {
    async press(name: RegExp) {
      const before = held.length;
      await page.getByRole("region", { name: "AI assistants" }).getByRole("button", { name }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
      await expect.poll(() => held.length).toBe(before + 1);
    },
    answer: (i: number, status: number) => held[i]!.fulfill(status === 204 ? { status } : { status, json: { error: "internal" } }),
  };
}
const WRONG = "Something went wrong. Try again.";

test("a disconnect that fails after its panel closed stands in that row, until the panel is opened", async ({ inWebApp: page }) => {
  const card = await open(page, { url: URL_, connections: [claude, chatgpt] });
  const deletes = await holdDeletes(page);
  await deletes.press(/^Claude/);
  await page.keyboard.press("Escape");
  await deletes.press(/^ChatGPT/);
  await page.keyboard.press("Escape");
  await deletes.answer(0, 500);
  const claudeRow = card.getByRole("button", { name: /^Claude/ });
  await expect(claudeRow).toContainText(WRONG);
  await expect(claudeRow).not.toContainText("Used today");
  await expect(card.getByRole("alert")).toHaveText(WRONG);
  await expect(card.getByRole("button", { name: /^ChatGPT/ })).toContainText("Used 18 Jan");
  // The row keeps the focus the panel gave back, and the mark takes the warn colour.
  await expect(card.getByRole("button", { name: /^ChatGPT/ })).toBeFocused();
  await expect(claudeRow.locator(".asfail")).toHaveCSS("color",
    await page.evaluate("(() => { const p = document.createElement('i'); p.style.color = 'var(--warn)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()") as string);
  await deletes.answer(1, 500);
  await expect(card.getByRole("button", { name: /^ChatGPT/ })).toContainText(WRONG);
  await expect(claudeRow).toContainText(WRONG);
  await claudeRow.click();
  await expect(page.getByRole("dialog", { name: "Claude" })).toContainText("Used today");
  await page.keyboard.press("Escape");
  await expect(claudeRow).toContainText("Used today");
  await expect(card.getByRole("button", { name: /^ChatGPT/ })).toContainText(WRONG);
});

test("a late failure speaks only for the newest press of an assistant still there", async ({ inWebApp: page }) => {
  const card = await open(page, { url: URL_, connections: [claude, chatgpt] });
  const deletes = await holdDeletes(page);
  const row = card.getByRole("button", { name: /^Claude/ });
  await deletes.press(/^Claude/);
  await page.keyboard.press("Escape");
  await deletes.press(/^Claude/);
  await page.keyboard.press("Escape");
  // The older press fails while the newer is out: nothing.
  await deletes.answer(0, 500);
  await page.waitForTimeout(300);
  await expect(row).toContainText("Used today");
  // Reopened while the newer is out: its failure stands in the open panel, not the row.
  await row.click();
  await deletes.answer(1, 500);
  const panel = page.getByRole("dialog", { name: "Claude" });
  await expect(panel.getByRole("alert")).toHaveText(WRONG);
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Used today");
  // Pressed twice, the second succeeds, then the first fails: the assistant is gone, nothing is said.
  await deletes.press(/^Claude/);
  await page.keyboard.press("Escape");
  await deletes.press(/^Claude/);
  await deletes.answer(3, 204);
  await expect(row).toHaveCount(0);
  await deletes.answer(2, 500);
  await page.waitForTimeout(300);
  await expect(card).not.toContainText(WRONG);
});

test("without a subscription the button says what the dock says", async ({ inWebApp: page }) => {
  const card = await open(page, { url: null, connections: [] });
  await expect(card).toContainText("Part of the Calodex subscription.");
  await card.getByRole("button", { name: "Subscribe" }).click();
  await expect(page).toHaveURL(/#\/pay$/);
});

/** The profile as an account without a subscription on a host that sells a yearly plan with free days. */
async function unpaid(page: Page, lapsed: boolean) {
  await page.route("**/v1/profile", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.entitlement = { active: false, status: "none", expiresAt: null, productId: null, lapsed };
    const plan = { checkoutUrl: "https://pay.example/y", price: "€39.99", pricePerMonth: "€3.33", perMonthSave: "", save: "", trialDays: 7 };
    body.paywall = { ...body.paywall, trialDays: 7, yearly: plan, promoYearly: null };
    await route.fulfill({ response: res, json: body });
  });
}

test("with free days there the button offers them", async ({ inWebApp: page }) => {
  await unpaid(page, false);
  const card = await open(page, { url: null, connections: [] });
  await expect(card.getByRole("button", { name: "Try it for free" })).toBeVisible();
});

test("after a subscription ended the free days are not promised", async ({ inWebApp: page }) => {
  await unpaid(page, true);
  const card = await open(page, { url: null, connections: [] });
  await expect(card.getByRole("button", { name: "Subscribe" })).toBeVisible();
});

test("after a subscription ends the assistants stay, paused", async ({ inWebApp: page }) => {
  const card = await open(page, { url: null, connections: [chatgpt] });
  await expect(card).toContainText("Your assistants are paused. They work again when you subscribe.");
  await expect(card).toContainText(/Paused · used 18 Jan/);
  await expect(card.getByRole("button", { name: "Subscribe" })).toBeVisible();
});
