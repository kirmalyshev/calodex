// Russian says «калории и БЖУ», not «макросы» (calodex_app#5279). «Макронутриент» is another word.
// Walks every `.ru` table the three workspaces export, and the compiled Russian catalogue.
import { describe, expect, it } from "bun:test";
import * as shared from "../shared/index.ts";
import { catalogText } from "../shared/i18n.ts";
import * as web from "../frontend/copy.ts";
import * as page from "../backend/web/copy.ts";
import * as connect from "../backend/web/connect-copy.ts";

/** `offerPerkVerdict` is drawn nowhere and is removed in its own change, in every language. */
const PENDING_REMOVAL = /\.offerPerkVerdict$/;

function russian(node: unknown, at: string, inRu: boolean, out: [string, string][], seen: Set<unknown>): void {
  if (typeof node === "string" || typeof node === "function") {
    if (inRu) out.push([at, String(node)]);
    return;
  }
  if (node === null || typeof node !== "object" || seen.has(node)) return;
  seen.add(node);
  for (const [k, v] of Object.entries(node)) russian(v, `${at}.${k}`, inRu || k === "ru", out, seen);
}

const lines: [string, string][] = [];
for (const [name, mod] of Object.entries({ shared, web, page, connect })) {
  russian(mod, name, false, lines, new Set());
}
for (const [id, text] of Object.entries(catalogText("ru"))) lines.push([`catalogue.${id}`, String(text)]);

describe("Russian copy", () => {
  it("is being read — tables from every workspace and the catalogue", () => {
    for (const prefix of ["shared.LOG_COPY.ru.", "web.WEB_COPY.ru.", "page.PAGE_COPY_BY_LANG.ru.", "catalogue.thread."]) {
      expect(lines.some(([at]) => at.startsWith(prefix)), prefix).toBe(true);
    }
  });

  it("never says «макросы»", () => {
    expect(lines.filter(([at, text]) => /макрос/i.test(text) && !PENDING_REMOVAL.test(at))).toEqual([]);
  });
});
