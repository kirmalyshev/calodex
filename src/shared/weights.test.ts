import { describe, expect, it } from "bun:test";
import { isNewerMeasurement, mergeProfileWeight } from "./weights.ts";

const at = (kg: number, measured_at: string) => ({ weight_kg: kg, weight_measured_at: measured_at });
const log = (manual: string[] = [], health: string[] = []) => ({
  manualWeightDates: manual, healthWeightDates: health,
});

describe("isNewerMeasurement", () => {
  it("is strict, and an unknown existing measurement loses", () => {
    expect(isNewerMeasurement("2026-08-02T08:00:00.000Z", null)).toBe(true);
    expect(isNewerMeasurement("2026-08-02T08:00:00.000Z", "2026-08-02T08:00:00.000Z")).toBe(false);
    expect(isNewerMeasurement("2026-08-02T08:00:00.000Z", "2026-08-02T09:00:00.000Z")).toBe(false);
    expect(isNewerMeasurement("not an instant", null)).toBe(false);
  });
});

describe("mergeProfileWeight", () => {
  const session = at(76, "2026-08-02T09:00:00.000Z");
  const account = at(80, "2026-08-01T08:00:00.000Z");

  it("touches nothing when the sign-in overlay carries no weight", () => {
    expect(mergeProfileWeight({
      overlay: undefined,
      account: { ...account, ...log(["2026-08-01"]) },
      session: log(["2026-08-02"]),
    })).toBeNull();
  });

  it("an account with no weight takes the session's pair", () => {
    expect(mergeProfileWeight({
      overlay: session,
      account: { weight_kg: null, weight_measured_at: null, ...log() },
      session: log(["2026-08-02"]),
    })).toEqual(session);
  });

  it("the newer measurement wins, as one pair", () => {
    expect(mergeProfileWeight({
      overlay: session,
      account: { ...account, ...log(["2026-08-01"]) },
      session: log(["2026-08-02"]),
    })).toEqual(session);
    expect(mergeProfileWeight({
      overlay: at(76, "2026-08-01T09:00:00.000Z"),
      account: { ...at(80, "2026-08-02T08:00:00.000Z"), ...log(["2026-08-02"]) },
      session: log(["2026-08-01"]),
    })).toEqual(at(80, "2026-08-02T08:00:00.000Z"));
  });

  it("a shared weigh-in day keeps the surviving account's pair even when the session's is newer", () => {
    expect(mergeProfileWeight({
      overlay: at(76, "2026-08-01T09:00:00.000Z"),
      account: { ...account, ...log(["2026-08-01"]) },
      session: log(["2026-08-01"]),
    })).toEqual(account);
  });

  it("an imported collision is part of the same-day rule too", () => {
    expect(mergeProfileWeight({
      overlay: at(76, "2026-08-01T09:00:00.000Z"),
      account: { ...account, ...log([], ["2026-08-01"]) },
      session: log([], ["2026-08-01"]),
    })).toEqual(account);
  });

  it("does not call an imported account row the log's keeper when the session typed that day", () => {
    const newerSession = at(76, "2026-08-01T09:00:00.000Z");
    expect(mergeProfileWeight({
      overlay: newerSession,
      account: { ...account, ...log([], ["2026-08-01"]) },
      session: log(["2026-08-01"]),
    })).toEqual(newerSession);
  });
});
