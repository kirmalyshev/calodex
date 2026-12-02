// axe over the web APPLICATION — #53's done check, enforced now: diary, chat, You and the offer,
// at a phone's width and a desktop's, failing on any wcag2a/aa or wcag21a/aa violation. The /start
// pages are the same check in a11y-axe.pw.ts, fixme'd until the /start half lands.
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, streakUnasked, test } from "./fixtures.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FIXTURE = "src/backend/web/browser/fixture-meal.png";

/** Let rise/grow land before measuring — axe reads opacity mid-flight as low contrast. Waits for
   every FINITE animation to finish rather than sleeping: a fixed 2 s covered the longest stagger
   on a quiet host and not on a loaded one, where the compositor lags the wall clock (#3510). An
   infinite animation, like .scan, never finishes, so it is left out of the poll. */
const settle = async (page: Page): Promise<void> => {
  // A function, not a string: the page's CSP forbids eval. `globalThis` because this workspace's
  // tsconfig has no DOM lib to type `document` against.
  await page.waitForFunction(() => {
    type Anim = { playState: string; effect: { getComputedTiming(): { iterations: number } } };
    const doc = (globalThis as unknown as { document: { getAnimations(): Anim[] } }).document;
    return doc.getAnimations().every((a) => a.effect.getComputedTiming().iterations === Infinity || a.playState === "finished");
  });
};

/** The page's violations as one line each — the list IS the failure message. */
const axeFindings = async (page: Page): Promise<string[]> =>
  (await new AxeBuilder({ page }).withTags(TAGS).analyze())
    .violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")} — ${v.help}`);

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`the diary, the chat, You and the offer have no axe violations at ${width}px`, async ({ inWebApp: page }) => {
    // Four pages, a photo analysis and four settles per viewport: a walk, not a check.
    test.slow();
    await page.setViewportSize({ width, height });

    // The offer is the first-meal flow's last step, reached the way app-first-meal.pw.ts reaches
    // it — and reaching it LOGS the meal that turns `/#/` into the diary for the last check.
    await streakUnasked(page);
    await page.goto("/#/");
    await page.getByRole("button", { name: "Upload a photo" }).click();
    await page.locator('input[type="file"]').setInputFiles(FIXTURE);
    await page.getByRole("button", { name: "Analyse my meal" }).click();
    await expect(page.getByText("Your first macros")).toBeVisible();
    await page.getByRole("button", { name: "Keep going" }).click();
    await expect(page.getByText("Every meal, like that one")).toBeVisible();
    expect(await axeFindings(page), "offer").toEqual([]);
    // Not now lands on Home, which asks the streak goal (#3906); Escape dismisses it for this
    // page load, so the diary at the end is reached without it.
    await page.getByRole("button", { name: "Not now" }).click();
    const streak = page.getByRole("dialog", { name: "Pick a streak to aim for" });
    await expect(streak).toBeVisible();
    await settle(page);
    expect(await axeFindings(page), "streak").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(streak).toHaveCount(0);

    await page.goto("/#/chat");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await settle(page);
    expect(await axeFindings(page), "chat").toEqual([]);

    await page.goto("/#/you/settings");
    // The Units row — a value+chevron button since #474 replaced the pill selects by ruling.
    await expect(page.getByRole("button", { name: /Units/ })).toBeVisible();
    // The `.dayhero` arrives on `rise` — mid-fade it reads low-contrast to axe (#228), so the
    // check waits for the end state like the chat's does.
    await settle(page);
    expect(await axeFindings(page), "you").toEqual([]);

    await page.goto("/#/");
    await expect(page.getByRole("heading", { name: "Home" })).toBeAttached();
    await expect(page.locator(".dayc .hk")).toBeVisible();
    await expect(streak).toHaveCount(0);
    await settle(page);
    expect(await axeFindings(page), "diary").toEqual([]);
  });
}
