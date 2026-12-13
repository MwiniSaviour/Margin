import { describe, expect, it } from "vitest";
import {
  applyLicense, entitlementStatus, loadState, saveState, type EntitlementState, type EntitlementStorage,
} from "./entitlement";
import type { LicenseClaims } from "./license";

const DAY = 86_400_000;

function memoryStore(initial: Record<string, string> = {}): EntitlementStorage & { values: Record<string, string> } {
  const values = { ...initial };
  return {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => { values[key] = value; },
  };
}

const claims: LicenseClaims = {
  iss: "scalmint-payments", aud: "studyguide", product: "studyguide",
  sub: "hash", ref: "PAY-1", kind: "one-time", months: 1,
  issuedAt: 0, expiresAt: 30 * DAY, platform: "any",
};

describe("entitlement", () => {
  it("anchors the trial at first launch", () => {
    const store = memoryStore();
    expect(loadState(store, 1_000).trialStartedAt).toBe(1_000);
  });

  it("stores a verified license and reports active access", async () => {
    const store = memoryStore();
    const state = await applyLicense(store, "token", 1_000, async () => claims);
    expect(state.licenseHighWaterMs).toBe(30 * DAY);
    expect((await entitlementStatus(state, 5_000, async () => claims)).status).toBe("active");
  });

  it("keeps paid access when the clock moves backwards", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "token", licenseHighWaterMs: 30 * DAY,
      email: "", reference: "PAY-1", lastOnlineCheckAt: 30 * DAY,
    };
    expect((await entitlementStatus(state, 1, async () => claims)).status).toBe("active");
  });

  it("reports expired when both trial and license are over", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 0,
      email: "", reference: "", lastOnlineCheckAt: 0,
    };
    expect((await entitlementStatus(state, 10 * DAY, async () => null)).status).toBe("expired");
    expect(saveState(memoryStore(), { ...state, email: "a@b.com" }).email).toBe("a@b.com");
  });

  it("gives 7 days of grace after a subscription expires", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 30 * DAY,
      email: "a@b.com", reference: "PAY-1", lastOnlineCheckAt: 30 * DAY,
    };
    const grace = await entitlementStatus(state, 35 * DAY, async () => null);
    expect(grace.status).toBe("expired");
    expect(grace.graceDaysLeft).toBe(2);
    expect(grace.locked).toBe(false);
    const locked = await entitlementStatus(state, 38 * DAY, async () => null);
    expect(locked.status).toBe("expired");
    expect(locked.graceDaysLeft).toBe(0);
    expect(locked.locked).toBe(true);
  });

  it("counts down the trial in days", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 0,
      email: "", reference: "", lastOnlineCheckAt: 0,
    };
    expect((await entitlementStatus(state, 4 * DAY, async () => null)).trialDaysLeft).toBe(3);
  });
});
