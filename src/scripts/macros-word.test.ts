// Three lines that said a literal «macros» to people who do not say it, and the first-meal title,
// which was «your first macros» word for word (calodex_app#5279). Rule: shared/AGENTS.md § Localization.
import { describe, expect, it } from "bun:test";
import { catalogText } from "../shared/i18n.ts";
import { LOG_COPY } from "../shared/app/log-copy.ts";
import { NUMBERS_COPY } from "../shared/app/numbers-copy.ts";
import { WEB_COPY } from "../frontend/copy.ts";

const LITERAL = /macro|makr[oaáó]|영양소|макро|μακρο|マクロ|매크로|宏量|營養素|มาโคร|मैक्रो|ম্যাক্রো|મૅક્રો|ಮ್ಯಾಕ್ರೋ|മാക്രോ|मॅक्रो|ମାକ୍ରୋ|ਮੈਕਰੋ|மேக்ரோ|మాక్రో/iu;

// `mr` and `or` keep today's title: no second reader vouched for a new one.
const TITLES = ["fr", "de", "it", "es", "vi", "id", "pt-BR", "ja", "ko", "zh-Hans", "zh-Hant", "tr", "pl", "nl", "uk", "sv", "th", "hi", "cs", "ro", "el", "hu", "da", "fi", "no", "sk", "hr", "sl", "ca", "ms", "pt-PT", "bn", "gu", "kn", "ml", "pa", "ta", "te", "bg", "sq"] as const;
const CAMERA = ["vi", "id", "ja", "ko", "zh-Hans", "zh-Hant", "tr", "uk", "sv", "th", "hi", "cs", "ro", "el", "hu", "fi", "sk", "hr", "sl", "ms", "bn", "sq"] as const;
const MANUAL = ["vi", "id", "ko", "tr", "uk", "sv", "th", "hi", "cs", "ro", "el", "hu", "fi", "sk", "hr", "sl", "ms", "bn", "kn"] as const;

describe("no literal «macros» where people do not say it", () => {
  it("catches the forms that were shipped", () => {
    const old = ["makra", "makrá", "makróid", "영양소", "makron", "makrot", "макросы", "マクロ"];
    expect(old.filter((w) => !LITERAL.test(w))).toEqual([]);
  });
  it("first-meal title, app and web", () => {
    const lines = TITLES.flatMap((l) => [[l, LOG_COPY[l]!.firstVerdict], [l, WEB_COPY[l]!.firstVerdictBeat]]);
    expect(lines.filter(([, text]) => LITERAL.test(text!))).toEqual([]);
  });
  it("camera-denied chat line", () => {
    const lines = CAMERA.map((l) => [l, String(catalogText(l)["thread.scripted.camera-denied"])]);
    expect(lines.filter(([, text]) => text === "undefined" || LITERAL.test(text!))).toEqual([]);
  });
  it("manual-entry row", () => {
    const lines = MANUAL.map((l) => [l, NUMBERS_COPY[l]!.rowEmpty]);
    expect(lines.filter(([, text]) => LITERAL.test(text!))).toEqual([]);
  });
});
