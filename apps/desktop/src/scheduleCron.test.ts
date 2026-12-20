import { describe, expect, it } from "vitest";
import { fromCron, toCron } from "./scheduleCron";

describe("fromCron", () => {
  it("reads the simple schedules the editor can build", () => {
    expect(fromCron("0 9 * * *")).toEqual({ time: "09:00", freq: "daily", custom: false });
    expect(fromCron("30 18 * * 1-5")).toEqual({ time: "18:30", freq: "weekdays", custom: false });
    expect(fromCron("5 8 * * 0,6")).toEqual({ time: "08:05", freq: "weekends", custom: false });
    expect(fromCron("5 8 * * 6,0")).toEqual({ time: "08:05", freq: "weekends", custom: false });
  });

  it("defaults an empty expression to daily 09:00 without calling it custom", () => {
    expect(fromCron("")).toEqual({ time: "09:00", freq: "daily", custom: false });
    expect(fromCron(null)).toEqual({ time: "09:00", freq: "daily", custom: false });
  });

  it("keeps an agent-written expression instead of clamping it", () => {
    expect(fromCron("15 7 * * 3")).toEqual({ time: "09:00", freq: "daily", custom: true, raw: "15 7 * * 3" });
    expect(fromCron("0 25 * * *")).toMatchObject({ custom: true, raw: "0 25 * * *" });
    expect(fromCron("0 9 1 * *")).toMatchObject({ custom: true, raw: "0 9 1 * *" });
    expect(fromCron("0 9 * *")).toMatchObject({ custom: true, raw: "0 9 * *" });
  });
});

describe("toCron", () => {
  it("builds the same simple schedules back", () => {
    expect(toCron("09:00", "daily")).toBe("0 9 * * *");
    expect(toCron("18:30", "weekdays")).toBe("30 18 * * 1-5");
    expect(toCron("08:05", "weekends")).toBe("5 8 * * 0,6");
  });

  it("round-trips every simple schedule", () => {
    for (const [time, freq] of [
      ["09:00", "daily"],
      ["18:30", "weekdays"],
      ["08:05", "weekends"],
    ]) {
      expect(fromCron(toCron(time, freq))).toMatchObject({ time, freq, custom: false });
    }
  });
});
