// The promo-code section in /admin, driven in a real browser (calodex_app#3895).
//
// Same reason this file exists as admin-prompts.pw.ts: the admin page is one template literal, so
// neither typecheck nor the API tests execute its script. The document and CSP are the real ones;
// only the admin API answers are stubbed.

import { expect, test, type Page } from "@playwright/test";
import { adminPage } from "../../api/admin.page.ts";

const NONCE = "pw-nonce";
const CSP =
  `default-src 'none'; style-src 'nonce-${NONCE}'; script-src 'nonce-${NONCE}'; `
  + "connect-src 'self'; font-src 'self'; img-src data: blob:; base-uri 'none'; form-action 'none'; "
  + "frame-ancestors 'none'";

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

type Row = {
  code: string; kind: "free" | "discount" | "trial"; days: number | null; discountCode: string | null;
  percent: number | null; checkoutUrl: string | null; expiresAt: string | null; maxRedemptions: number | null;
  redeemed: number; status: "live" | "expired" | "exhausted";
};
const row = (over: Partial<Row>): Row => ({
  code: "CODE", kind: "free", days: 30, discountCode: null, percent: null, checkoutUrl: null,
  expiresAt: null, maxRedemptions: null, redeemed: 0, status: "live", ...over,
});

async function stub(page: Page, rows: Row[], opts: { createErrors?: string[] } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  await page.route("**/admin", (r) => r.fulfill({
    status: 200, contentType: "text/html; charset=utf-8",
    headers: { "content-security-policy": CSP }, body: adminPage(NONCE),
  }));
  await page.route("**/start/session/token", (r) => r.fulfill(json({ token: "pw-not-a-real-bearer" })));
  await page.route("**/admin/api/push-templates**", (r) => r.fulfill(json({ rows: [], langs: ["en"], meta: { placeholders: [] }, keys: [] })));
  await page.route("**/admin/api/promo-codes**", (r) => {
    const req = r.request();
    const url = new URL(req.url());
    const body = req.method() === "GET" ? null : req.postDataJSON();
    if (req.method() !== "GET") calls.push({ method: req.method(), path: url.pathname, body });
    if (req.method() === "GET") return r.fulfill(json({ promos: rows }));
    if (req.method() === "POST" && url.pathname === "/admin/api/promo-codes") {
      if (opts.createErrors) return r.fulfill(json({ errors: opts.createErrors }, 422));
      const made = row({
        code: String((body as { code: string }).code).trim().toUpperCase(),
        kind: (body as { kind: Row["kind"] }).kind,
        days: (body as { days?: number | null }).days ?? null,
        discountCode: (body as { discountCode?: string | null }).discountCode ?? null,
        percent: (body as { percent?: number | null }).percent ?? null,
        checkoutUrl: (body as { checkoutUrl?: string | null }).checkoutUrl ?? null,
        maxRedemptions: (body as { maxRedemptions?: number | null }).maxRedemptions ?? null,
      });
      rows.push(made);
      return r.fulfill(json({ promo: made }));
    }
    if (req.method() === "POST" && url.pathname.endsWith("/disable")) {
      const code = decodeURIComponent(url.pathname.split("/").at(-2)!);
      rows = rows.map((x) => x.code === code ? { ...x, status: "expired", expiresAt: new Date().toISOString() } : x);
      return r.fulfill(json({ promo: rows.find((x) => x.code === code) }));
    }
    return r.fulfill(json({ errors: ["unexpected"] }, 500));
  });
  return calls;
}

test("the section renders rows, switches the form by kind, creates and reloads", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const rows = [
    row({ code: "SAVE25", kind: "discount", days: null, discountCode: "RCSAVE25", percent: 25 }),
    row({ code: "TRY90", kind: "trial", days: 90, checkoutUrl: "https://pay.rev.cat/try90/{userId}", redeemed: 4, maxRedemptions: 4, status: "exhausted" }),
  ];
  const calls = await stub(page, rows);
  await page.goto("/admin#promo-codes");

  await expect(page.locator("#view-title")).toHaveText("Promo codes");
  await expect(page.locator("#promo-list tbody tr")).toHaveCount(2);
  await expect(page.locator("#promo-list")).toContainText("SAVE25");
  await expect(page.locator("#promo-list")).toContainText("25% off · RCSAVE25");
  await expect(page.locator("#promo-list")).toContainText("exhausted");

  await expect(page.locator("#promo-days-wrap")).toBeVisible();
  await page.selectOption("#promo-kind", "discount");
  await expect(page.locator("#promo-days-wrap")).toBeHidden();
  await expect(page.locator("#promo-discount-wrap")).toBeVisible();
  await expect(page.locator("#promo-cap-wrap")).toBeHidden();
  await page.selectOption("#promo-kind", "trial");
  await expect(page.locator("#promo-checkout-wrap")).toBeVisible();
  await expect(page.locator("#promo-discount-wrap")).toBeHidden();

  await page.fill("#promo-code", " launch-2026 ");
  await page.fill("#promo-days", "45");
  await page.fill("#promo-checkout-url", "https://pay.rev.cat/launch/{userId}");
  await page.fill("#promo-cap", "100");
  await page.click("#promo-create");
  await expect(page.locator("#promo-note")).toContainText("LAUNCH-2026 created");
  await expect(page.locator("#promo-list")).toContainText("LAUNCH-2026");
  expect(calls[0]).toMatchObject({
    method: "POST", path: "/admin/api/promo-codes",
    body: { code: " launch-2026 ", kind: "trial", days: 45, checkoutUrl: "https://pay.rev.cat/launch/{userId}", maxRedemptions: 100 },
  });
  expect(calls[0]?.body).not.toHaveProperty("discountCode");
  expect(errors).toEqual([]);
});

test("server validation errors land beside the form", async ({ page }) => {
  const rows: Row[] = [];
  await stub(page, rows, { createErrors: ["days is required", "expiresAt must be in the future"] });
  await page.goto("/admin#promo-codes");
  await page.fill("#promo-code", "BROKEN");
  await page.click("#promo-create");
  await expect(page.locator("#promo-errors")).toContainText("days is required");
  await expect(page.locator("#promo-errors")).toContainText("expiresAt must be in the future");
});

test("disable confirms, posts to the row route and reloads the table", async ({ page }) => {
  const rows = [row({ code: "STOPME" })];
  const calls = await stub(page, rows);
  page.on("dialog", (d) => void d.accept());
  await page.goto("/admin#promo-codes");
  await page.getByRole("button", { name: "Disable" }).click();
  await expect(page.locator("#promo-note")).toContainText("STOPME disabled");
  await expect(page.locator("#promo-list")).toContainText("expired");
  expect(calls.some((c) => c.method === "POST" && c.path === "/admin/api/promo-codes/STOPME/disable")).toBe(true);
});

test("at phone width the create form stacks rather than truncating the kind picker", async ({ page }) => {
  await stub(page, []);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin#promo-codes");
  const code = await page.locator("#promo-code").boundingBox();
  const kind = await page.locator("#promo-kind").boundingBox();
  expect(code).not.toBeNull();
  expect(kind).not.toBeNull();
  expect(Math.abs(code!.x - kind!.x)).toBeLessThan(2);
  expect(kind!.y).toBeGreaterThan(code!.y + code!.height);
});
