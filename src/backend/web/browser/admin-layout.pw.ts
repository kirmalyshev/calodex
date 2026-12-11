import { expect, test } from "@playwright/test";
import { adminPage } from "../../api/admin.page.ts";

const switches = ["grounding.photo", "grounding.text"].map((key) => ({
  key, enabled: true, setBy: null, setByEmail: null, setAt: null,
}));
const values = [
  { key: "photo.compression", value: 0.8 },
  { key: "photo.max_edge_px", value: 768 },
].map((value) => ({ ...value, setBy: null, setByEmail: null, setAt: null }));

for (const width of [1440, 390]) {
  test(`admin setting labels, inputs, and controls fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/admin") return route.fulfill({ contentType: "text/html", body: adminPage("test-nonce") });
      if (path === "/start/session/token") return route.fulfill({ json: { token: "test" } });
      if (path === "/admin/api/push-templates") return route.fulfill({ json: { keys: [] } });
      if (path === "/admin/api/switches") return route.fulfill({ json: { switches, recent: [] } });
      if (path === "/admin/api/values") return route.fulfill({ json: { values, recent: [] } });
      return route.fulfill({ status: 404 });
    });
    await page.goto("http://admin.test/admin#food");
    await page.locator("#body-food").waitFor({ state: "visible" });
    expect(await page.locator("#switches .srow").count()).toBe(2);
    expect(await page.locator("#values .srow").count()).toBe(2);

    const rows = await page.locator("#switches .srow, #values .srow").evaluateAll((nodes) =>
      nodes.map((row) => {
        const label = row.querySelector(".t")!.getBoundingClientRect();
        const control = row.querySelector("button")!.getBoundingClientRect();
        const input = row.querySelector("input")?.getBoundingClientRect();
        const card = row.parentElement!.getBoundingClientRect();
        const button = row.querySelector("button")!;
        return {
          labelWidth: label.width,
          labelRight: label.right,
          labelBottom: label.bottom,
          controlLeft: control.left,
          controlTop: control.top,
          controlRight: control.right,
          controlWidth: control.width,
          controlTextFits: button.scrollWidth <= button.clientWidth,
          inputLeft: input?.left,
          inputTop: input?.top,
          inputRight: input?.right,
          inputWidth: input?.width,
          cardRight: card.right,
        };
      }));
    const chips = await page.locator("#switches .chip").evaluateAll((ns) => ns.map((n) => n.getBoundingClientRect().width));
    for (const chip of chips) expect(chip).toBeLessThan(80);
    for (const row of rows) {
      expect(row.labelWidth).toBeGreaterThan(width === 390 ? 270 : 300);
      expect(row.controlRight).toBeLessThanOrEqual(row.cardRight);
      expect(row.controlTextFits).toBe(true);
      // The control ends at the row's padding: no empty column and gap after it on a phone.
      if (width === 390) expect(row.cardRight - row.controlRight).toBeLessThanOrEqual(16);
      if (width === 390) expect(row.labelBottom).toBeLessThanOrEqual(row.controlTop);
      else expect(row.labelRight).toBeLessThanOrEqual(row.inputLeft ?? row.controlLeft);
      if (row.inputWidth !== undefined) {
        expect(row.inputWidth).toBeLessThanOrEqual(120);
        expect(row.inputRight).toBeLessThanOrEqual(row.controlLeft);
        if (width === 390) expect(row.labelBottom).toBeLessThanOrEqual(row.inputTop!);
      }
    }
  });
}
