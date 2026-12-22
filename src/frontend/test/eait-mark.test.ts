// calodex_app#4908: the app icon's mark carries gradient and clip ids, and `url(#id)` resolves to the
// FIRST element in the document with that id. The web app draws the mark in the top bar and beside
// every coach line, so each copy it makes needs ids of its own, or one hidden copy blanks the rest.
import { expect, test } from "bun:test";
import { Glob } from "bun";

const DIR = new URL("..", import.meta.url).pathname;

test("every mark the web app draws comes from eaitMarkEl, which gives each one a fresh scope", async () => {
  const kit = await Bun.file(`${DIR}kit.ts`).text();
  expect(kit).toMatch(/export const eaitMarkEl = [\s\S]*?brandSvg\("eait", \{ \.\.\.opts, scope: `m\$\{\+\+marks\}` \}\)/);
  const direct: string[] = [];
  for await (const f of new Glob("**/*.ts").scan(DIR)) {
    if (f.startsWith("test/") || f.startsWith("server/")) continue;
    const src = await Bun.file(`${DIR}${f}`).text();
    if (f !== "kit.ts" && /brandSvg\(\s*"eait"/.test(src)) direct.push(f);
  }
  expect(direct).toEqual([]);
  expect(await Bun.file(`${DIR}shell.ts`).text()).toContain("eaitMarkEl()");
});
