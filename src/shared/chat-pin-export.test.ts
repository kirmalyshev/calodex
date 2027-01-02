// The phone imports the pin from the package root.
import { expect, test } from "bun:test";
import * as shared from "./index.ts";

test("the package exports the composer's pin table", () => {
  expect(typeof shared.movePin).toBe("function");
  expect(shared.NO_PIN).toEqual({ state: "none" });
});
