import { describe, expect, it } from "vitest";
import { accrueActiveTime, createActiveTimer, markActiveTime } from "./activeTime";

describe("active time", () => {
  it("counts active time and stops after the idle cutoff", () => {
    const timer = createActiveTimer(0);

    expect(accrueActiveTime(timer, 60_000, true)).toBe(60_000);
    expect(accrueActiveTime(timer, 120_000, true)).toBe(60_000);
    expect(accrueActiveTime(timer, 180_000, true)).toBe(0);
    expect(timer.totalMs).toBe(120_000);
  });

  it("resumes without counting the idle gap", () => {
    const timer = createActiveTimer(0);

    expect(accrueActiveTime(timer, 60_000, true)).toBe(60_000);
    expect(accrueActiveTime(timer, 180_000, true)).toBe(60_000);
    markActiveTime(timer, 240_000);

    expect(accrueActiveTime(timer, 300_000, true)).toBe(60_000);
    expect(timer.totalMs).toBe(180_000);
  });

  it("does not count time while hidden or unfocused", () => {
    const timer = createActiveTimer(0);

    expect(accrueActiveTime(timer, 60_000, false)).toBe(0);
    expect(accrueActiveTime(timer, 120_000, false)).toBe(0);
    expect(timer.totalMs).toBe(0);
  });

  it("keeps active seconds when activity happens within the cutoff", () => {
    const timer = createActiveTimer(0);

    expect(accrueActiveTime(timer, 60_000, true)).toBe(60_000);
    markActiveTime(timer, 90_000);

    expect(accrueActiveTime(timer, 120_000, true)).toBe(60_000);
    expect(timer.totalMs).toBe(120_000);
  });
});
