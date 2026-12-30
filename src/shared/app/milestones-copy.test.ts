// The streak card's one sentence under the marks (`web/milestones-streak.html`,
// `phone/milestones-streak.html`). The states are server-computed in `DaysResponse`; what is
// pinned here is which words each state gets, because a line saying "log today" under a meal
// already logged today is the exact contradiction this card exists to avoid.

import { describe, expect, it } from "bun:test";
import type { DaysResponse, DiaryDay } from "../contract.ts";
import { LANGS_READY, UNIT_KCAL } from "../lang.ts";
import { milestonesCopyFor, streakCardLine } from "./milestones-copy.ts";

const day = (date: string, over: Partial<DiaryDay>): DiaryDay => ({
  date,
  when: date === "2026-10-10" ? "today" : "past",
  logged: false,
  kcal: null,
  calories: null as never,
  streak: null,
  underFloor: false,
  ...over,
});

const response = (today: DiaryDay, streak: number): DaysResponse => ({
  days: [today],
  targetKcal: 1800,
  streak,
  streakLongest: streak,
  streakState: "holding",
  streakEndedAt: 0,
  floorKcal: 1500,
  unseenBadges: [],
});

const line = (d: DaysResponse, lang = "en" as const) =>
  streakCardLine(d, milestonesCopyFor(lang).streak, lang, "1500");

describe("streakCardLine", () => {
  it("says the day is logged but counts from the floor when today's meals are still under it", () => {
    const today = day("2026-10-10", { logged: true, kcal: 900, streak: "pending", underFloor: true });
    expect(line(response(today, 0))).toEqual({ rest: "Logged. Today counts from 1500kcal." });
  });

  it("uses the account's floor rather than a constant, and does so with a streak already holding", () => {
    const today = day("2026-10-10", { logged: true, kcal: 900, streak: "pending", underFloor: true });
    const d = response(today, 4);
    expect(streakCardLine(d, milestonesCopyFor("en").streak, "en", "1200"))
      .toEqual({ rest: "Logged. Today counts from 1200kcal." });
  });

  it("does not repeat the unit when the caller honours the floor argument's contract", () => {
    // Web passes the formatted figure with UNIT_KCAL, as bent-floor lines need; the approved
    // under-floor sentence carries its own unit, so only the figure may be interpolated there.
    const today = day("2026-10-10", { logged: true, kcal: 900, streak: "pending", underFloor: true });
    expect(streakCardLine(response(today, 0), milestonesCopyFor("en").streak, "en", "1,500kcal"))
      .toEqual({ rest: "Logged. Today counts from 1,500kcal." });
  });

  it("keeps the nothing-logged lines apart: no streak starts, a held streak continues", () => {
    const today = day("2026-10-10", { streak: "pending" });
    expect(line(response(today, 0))).toEqual({ rest: "Log today to start your streak." });
    expect(line(response(today, 4))).toEqual({ rest: "Log today to make it 5." });
  });

  it("has the under-floor line in every shipped language, with the floor placeholder and its own unit intact", () => {
    for (const lang of LANGS_READY) {
      const template = milestonesCopyFor(lang).streak.loggedUnderFloor;
      expect(template, lang).toBeTruthy();
      expect(template, lang).toContain(`{floor}${UNIT_KCAL[lang]}`);
    }
  });

  it("draws the approved milestones footnote in English", () => {
    expect(milestonesCopyFor("en").settings.note).toBe("With celebrations off you still earn badges. Nothing pops up.");
  });
});
