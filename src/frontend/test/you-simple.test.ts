// The subscription panel's trial length is read off the plan the sold product names (#3834):
// a legacy monthly trial already running must not borrow Yearly's length now that new trials are
// Yearly-only. DOM rendering is covered by the browser suite; this guard pins the selection rule.
import { expect, test } from "bun:test";

const src = await Bun.file(new URL("../screens/you.ts", import.meta.url)).text();

test("the running trial's length comes from its own product's plan", () => {
  expect(src).toContain('const yearly = !e.productId || /year/i.test(e.productId);');
  expect(src).toContain('me!.paywall?.yearly?.trialDays : me!.paywall?.monthly?.trialDays');
});
