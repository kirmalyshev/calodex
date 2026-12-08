import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

const retired = "sp" + "ud";
const retiredMarkup = new RegExp(`${retired}Svg|class="${retired}|\\.${retired}\\b`, "i");

// ieat-app#3177: no web page draws the retired mascot.
test("no /start page draws or styles the retired mascot", () => {
  const dir = new URL("./page/", import.meta.url).pathname;
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  for (const f of files) {
    const src = readFileSync(dir + f, "utf8");
    expect(src, f).not.toMatch(retiredMarkup);
    expect(src, f).not.toMatch(/offer-hero|shared\/mascot/);
  }
});
