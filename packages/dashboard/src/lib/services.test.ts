import { describe, expect, it } from "vitest";
import { errorRateLabel, sortServices, type ServiceRow } from "./services";

const now = new Date("2026-12-07T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const row = (service: string, minutes: number, openAnomalies = 0): ServiceRow => ({
  service,
  lastLogAt: ago(minutes),
  linesLastHour: 100,
  errorsLastHour: 1,
  openAnomalies,
});

describe("errorRateLabel", () => {
  it("shows a dash when there is nothing to divide", () => {
    expect(errorRateLabel(null, 100)).toBe("—");
    expect(errorRateLabel(3, null)).toBe("—");
    expect(errorRateLabel(0, 0)).toBe("—");
  });
  it("keeps one decimal under ten percent and rounds above", () => {
    expect(errorRateLabel(0, 200)).toBe("0%");
    expect(errorRateLabel(3, 94)).toBe("3.2%");
    expect(errorRateLabel(30, 100)).toBe("30%");
  });
});

describe("sortServices", () => {
  it("puts open anomalies first, then stopped services, then healthy ones, then by name", () => {
    const sorted = sortServices(
      [row("b-healthy", 0), row("a-healthy", 1), row("stale", 90), row("broken", 0, 2)],
      now,
    ).map((r) => r.service);
    expect(sorted).toEqual(["broken", "stale", "a-healthy", "b-healthy"]);
  });
  it("does not mutate its input", () => {
    const input = [row("b", 0), row("a", 90)];
    sortServices(input, now);
    expect(input.map((r) => r.service)).toEqual(["b", "a"]);
  });
});
