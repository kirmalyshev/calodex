// A profile read that is forgotten while it is in flight still gives render() its answer: the
// screen must not open on the shell's error line only because the shared cache stayed empty.
import type { Response as PlaywrightResponse } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const profilePatch = (res: PlaywrightResponse): boolean =>
  res.url().includes("/v1/profile") && res.request().method() === "PATCH";

test("a profile read invalidated during render still draws the screen", async ({ inWebApp: page }) => {
  let patchReads = 0;
  let profileReadWaiting = 0;
  let holdProfileRead = false;
  let releaseSecondPatch: () => void = () => {};
  let releaseProfileRead: () => void = () => {};
  const secondPatchGate = new Promise<void>((resolve) => { releaseSecondPatch = resolve; });
  const profileReadGate = new Promise<void>((resolve) => { releaseProfileRead = resolve; });

  await page.route("**/v1/profile", async (route) => {
    const method = route.request().method();
    if (method === "PATCH") {
      patchReads += 1;
      const res = await route.fetch();
      if (patchReads === 2) await secondPatchGate;
      return route.fulfill({ response: res });
    }
    if (method === "GET" && holdProfileRead) {
      const res = await route.fetch();
      profileReadWaiting += 1;
      await profileReadGate;
      return route.fulfill({ response: res });
    }
    return route.fallback();
  });

  await page.goto("/#/you");
  const burned = page.getByRole("switch", { name: /Add burned calories/ });
  const rollover = page.getByRole("switch", { name: /Roll over calories/ });
  await expect(burned).toBeVisible();

  const firstPatch = page.waitForResponse(profilePatch);
  await burned.click();
  await firstPatch;
  await page.evaluate(`new Promise((resolve) => requestAnimationFrame(() => resolve(null)))`);

  const secondPatch = page.waitForResponse(profilePatch);
  await rollover.click();
  await expect.poll(() => patchReads).toBe(2);

  holdProfileRead = true;
  await page.getByRole("button", { name: /^Settings/ }).click();
  await expect.poll(() => profileReadWaiting).toBe(1);

  releaseSecondPatch();
  await secondPatch;
  await page.evaluate(`new Promise((resolve) => requestAnimationFrame(() => resolve(null)))`);
  releaseProfileRead();

  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
});
