// A panel's close button (#1218): a 36px circle, as the boards draw it, that a finger can still hit
// at 44. `.card button:not(.opt)` draws every card button a 44px pill, and made this one an oval.

import { expect, test } from "./fixtures.ts";

for (const width of [1440, 390]) {
  test(`the panel's close button is a 36px circle with a 44px tap area at ${width}`, async ({ inWebApp: page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/you/settings");
    await page.getByRole("button", { name: /^Units/ }).click();
    const panel = page.getByRole("dialog", { name: "Units" });
    const close = panel.locator(".phead button.ib");
    // The panel rises in: measured once it stands still.
    await panel.evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a: { finished: Promise<unknown> }) => a.finished)));

    const box = (await close.boundingBox())!;
    expect([box.width, box.height]).toEqual([36, 36]);
    await expect(close).toHaveCSS("border-radius", "50%");

    // Three pixels outside the circle's box on each side is still the button.
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    for (const [dx, dy] of [[-21, 0], [21, 0], [0, -21], [0, 21]] as const) {
      // A string, because this file is typechecked without the DOM.
      expect(await page.evaluate<boolean>(`document.elementFromPoint(${x + dx}, ${y + dy}).matches(".phead button.ib")`)).toBe(true);
    }
    await page.mouse.click(x, y + 21);
    await expect(panel).toHaveCount(0);
  });
}
