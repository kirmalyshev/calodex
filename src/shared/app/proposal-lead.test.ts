import { expect, test } from "bun:test";
import { proposalLead } from "./proposal-lead.ts";
import { chatScreenCopyFor } from "./chat-copy.ts";

const MONDAY = "2026-12-28";

test("an offer for today asks about today", () => {
  const at = new Date("2026-12-28T10:00:00Z");
  expect(proposalLead("en", MONDAY, "Europe/Berlin", at)).toBe(chatScreenCopyFor("en").proposalCheck);
});

test("an offer typed on an earlier day names that day", () => {
  const at = new Date("2026-12-31T10:00:00Z");
  expect(proposalLead("en", MONDAY, "Europe/Berlin", at)).toBe("Logging to Monday 28 December — look right?");
  expect(proposalLead("de", MONDAY, "Europe/Berlin", at)).toContain("Montag, 28. Dezember");
});

test("the day turns by the account's time zone, not the device's", () => {
  // 23:30 UTC on the 28th: already the 29th in Tokyo, still the 28th in Los Angeles.
  const at = new Date("2026-12-28T23:30:00Z");
  expect(proposalLead("en", MONDAY, "America/Los_Angeles", at)).toBe(chatScreenCopyFor("en").proposalCheck);
  expect(proposalLead("en", MONDAY, "Asia/Tokyo", at)).toContain("Monday 28 December");
});
