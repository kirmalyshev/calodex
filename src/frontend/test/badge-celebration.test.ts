// calodex_app#4591: the browser celebrates a badge the moment it is earned, and a day-goal
// badge's screen names the day it belongs to so it never reads as the meal's reward.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { BADGES } from "../../shared/milestones.ts";

const screen = readFileSync(new URL("../screens/milestones.ts", import.meta.url), "utf8");
const today = readFileSync(new URL("../screens/today.ts", import.meta.url), "utf8");

test("every badge has a web medal bitmap", () => {
  const missing = BADGES.map(({ id }) => id).filter(
    (id) => !existsSync(new URL(`../static/medals/${id}.webp`, import.meta.url)),
  );
  expect(missing).toEqual([]);
});

test("web awards open on the spot, every unseen id presented and marked seen together", () => {
  expect(screen).not.toMatch(/WEB_OPENED_AT|earnedBadgeCelebrationSplit/);
  expect(screen).toMatch(/badgeUnlocked\(m\.unseen, m\.badges\)/);
  expect(screen).toMatch(/postMilestonesSeen\(\[\.\.\.unseen\]\)/);
});

test("Home reads the award rows so the popup can name the goal day", () => {
  expect(today).not.toMatch(/badgeUnlocked\(lastDays\.unseenBadges\)/);
  expect(today).toMatch(/presentAwards\(\)/);
});

test("the popup names the goal day in the reader's language", () => {
  expect(screen).toMatch(/goalDate/);
  expect(screen).toMatch(/weekdayLong\(lang, goalDate\)/);
});

test("the wall and popup use localized words for the new goal medals", () => {
  expect(screen).toMatch(/badgeWordsFor\(lang, b\)/);
  expect(screen).toMatch(/badgeWordsFor\(lang, badge\)/);
});
