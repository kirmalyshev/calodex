// calodex_app#4591: the browser celebrates a day-goal badge on a fresh open, never as the
// answer to the meal write that evaluated it.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const screen = readFileSync(new URL("../screens/milestones.ts", import.meta.url), "utf8");
const today = readFileSync(new URL("../screens/today.ts", import.meta.url), "utf8");

test("web awards are split against the page open and only presented ids are marked seen", () => {
  expect(screen).toMatch(/WEB_OPENED_AT|webOpenedAt/);
  expect(screen).toMatch(/earnedBadgeCelebrationSplit\(/);
  expect(screen).toMatch(/badgeUnlocked\(split\.present, m\.badges\)/);
  expect(screen).toMatch(/postMilestonesSeen\(\[\.\.\.unseen\]\)/);
});

test("Home reads the award metadata instead of opening straight off the write response", () => {
  expect(today).not.toMatch(/badgeUnlocked\(lastDays\.unseenBadges\)/);
  expect(today).toMatch(/presentAwards\(lastDays\.unseenBadges\)/);
});

test("the popup names the goal day in the reader's language", () => {
  expect(screen).toMatch(/goalDate/);
  expect(screen).toMatch(/weekdayLong\(lang, goalDate\)/);
});
