// «Много {noun}» takes the genitive in Russian; «в норме» keeps the nominative (calodex_app#5279).
import { describe, expect, it } from "bun:test";
import { verdictInlineLabel, verdictPillLabel } from "./verdicts.ts";
import { capVerdictLines } from "./chat.ts";

describe("Russian verdict words", () => {
  it("puts the noun after «много» in the genitive", () => {
    expect(verdictPillLabel("weight", "warn", "ru")).toBe("Много калорий");
    expect(verdictPillLabel("ldl", "bad", "ru")).toBe("Очень много насыщенных жиров");
    expect(verdictInlineLabel("kidneys", "warn", "ru")).toBe("много натрия");
    expect(verdictInlineLabel("ldl", "warn", "ru")).toBe("много насыщенных жиров");
  });

  it("says the same under a card", () => {
    const [line] = capVerdictLines({
      verdicts: { ldl: "warn" }, meal: { satfat_g: 9, sodium_mg: 0 }, targets: { satfat_g: 20, sodium_mg: 2000 },
      eatenToday: { satfat_g: 9, sodium_mg: 0 },
    } as never, "ru");
    expect(line).toStartWith("Много насыщенных жиров для одного приёма пищи");
  });

  it("keeps the nominative where the noun is the subject", () => {
    expect(verdictPillLabel("weight", "good", "ru")).toBe("Калории — в норме");
  });

  it("leaves every other language's words as they were", () => {
    expect(verdictPillLabel("weight", "warn", "en")).toBe("Calories high");
    expect(verdictInlineLabel("ldl", "bad", "en")).toBe("saturated fat very high");
  });
});
