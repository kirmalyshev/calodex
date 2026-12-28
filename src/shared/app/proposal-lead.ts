// The line over a meal offer. An offer carries the day its words were typed, and a held one is
// answered when access arrives, which can be days later: "today" is said only when it is.
import type { Lang } from "../types.ts";
import { localDate } from "../dates.ts";
import { LANG_TAG, latn } from "../lang.ts";
import { chatScreenCopyFor } from "./chat-copy.ts";
import { homeCopyFor } from "./home-copy.ts";

export function proposalLead(lang: Lang, date: string, zone: string, at: Date = new Date()): string {
  if (date === localDate(zone, at)) return chatScreenCopyFor(lang).proposalCheck;
  // The day as Home's own offer names it.
  const day = latn(new Intl.DateTimeFormat(LANG_TAG[lang], {
    timeZone: "UTC", weekday: "long", day: "numeric", month: "long",
  }).format(new Date(`${date}T12:00:00Z`)));
  return homeCopyFor(lang).webProposalLead.replace("{day}", day);
}
