import { describe, expect, test } from "bun:test";
import { countText, LANGS_READY, t } from "../lang.ts";
import { CHAT_SCREEN_COPY } from "./chat-copy.ts";

describe("the chat's words for a reply and for one photo too many", () => {
  test("every app language has all three, and the limit carries the server's number", () => {
    for (const lang of LANGS_READY) {
      const c = t(lang)(CHAT_SCREEN_COPY);
      expect([lang, c.reply.length > 0, c.pickSmaller.length > 0]).toEqual([lang, true, true]);
      for (const n of [1, 2, 4, 5, 11, 22]) {
        const line = countText(lang)(c.photoLimit, n);
        expect([lang, n, line.includes("{n}"), /\d|[०-९০-৯੦-੯૦-૯୦-୯௦-௯౦-౯೦-೯൦-൯]/.test(line)]).toEqual([lang, n, false, true]);
      }
    }
  });

  test("each language has the plural forms its numbers ask for", () => {
    for (const lang of LANGS_READY) {
      const forms = t(lang)(CHAT_SCREEN_COPY).photoLimit;
      const rules = new Intl.PluralRules(lang);
      const need = [...new Set([2, 3, 4, 5, 10, 11, 12, 21, 22].map((n) => rules.select(n)))];
      expect([lang, need.filter((c) => forms[c] === undefined)]).toEqual([lang, []]);
    }
  });

  test("a screen reader has a name for each of the four tick states", () => {
    for (const lang of LANGS_READY) {
      const c = t(lang)(CHAT_SCREEN_COPY);
      const names = [c.waitingToSend, c.tickSent, c.tickDelivered, c.tickFailed];
      expect([lang, new Set(names.filter(Boolean)).size]).toEqual([lang, 4]);
    }
    const en = t("en")(CHAT_SCREEN_COPY);
    expect([en.tickSent, en.tickDelivered, en.tickFailed]).toEqual(["Sent", "Delivered", "Not sent"]);
  });

  test("English", () => {
    const en = t("en")(CHAT_SCREEN_COPY);
    expect([en.reply, countText("en")(en.photoLimit, 4), en.pickSmaller])
      .toEqual(["Reply", "Only 4 photos at a time. Send these first.", "Pick a smaller one."]);
  });

  test("a quote of the person's own line is headed You, never the weight log's 'typed by hand'", () => {
    for (const lang of LANGS_READY) expect([lang, t(lang)(CHAT_SCREEN_COPY).quoteYou.length > 0]).toEqual([lang, true]);
    expect([t("en")(CHAT_SCREEN_COPY).quoteYou, t("ru")(CHAT_SCREEN_COPY).quoteYou]).toEqual(["You", "Ты"]);
  });
});
