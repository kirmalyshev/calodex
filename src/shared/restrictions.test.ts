import { describe, expect, it } from "bun:test";
import { dietsOf, isMedicalOption, medicalOptionsOf } from "./restrictions.ts";

describe("the restriction set readers", () => {
  it("reads every diet in vocabulary order, balanced when none", () => {
    expect(dietsOf(["vegan", "ldl", "pescatarian"])).toEqual(["pescatarian", "vegan"]);
    expect(dietsOf([])).toEqual(["balanced"]);
    expect(dietsOf(["ldl", "med_bp"])).toEqual(["balanced"]);
  });

  it("reads capped tags in vocabulary order, then admin ids sorted", () => {
    expect(medicalOptionsOf(["med_iron", "vegan", "lowsugar", "med_bp", "kidneys"]))
      .toEqual(["kidneys", "lowsugar", "med_bp", "med_iron"]);
  });

  it("accepts a capped tag or a well-formed admin id, nothing else", () => {
    expect(isMedicalOption("kidneys")).toBe(true);
    expect(isMedicalOption("med_bp")).toBe(true);
    for (const v of ["bp", "med_", "constructor", "vegan", "med_Bad"]) expect(isMedicalOption(v)).toBe(false);
  });
});
