import { describe, expect, it } from "vitest";
import {
  applyLicense, entitlementStatus, loadState, saveCredentials, saveState, type EntitlementState, type EntitlementStorage,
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

const HASH = "a".repeat(64);
const claims: LicenseClaims = {
  iss: "scalmint-payments", aud: "studyguide", product: "studyguide",
  sub: HASH, ref: "PAY-1", kind: "one-time", months: 1,
  issuedAt: 0, expiresAt: 30 * DAY, platform: "any",
};

describe("entitlement", () => {
  it("anchors the trial at first launch", () => {
    const store = memoryStore();
    expect(loadState(store, 1_000).trialStartedAt).toBe(1_000);
  });

  it("stores the entered email and reference for the next visit", () => {
    const store = memoryStore();
    saveCredentials(store, "learner@example.com", "SG-PAID-1", 1_000);
    expect(loadState(store, 2_000)).toMatchObject({ email: "learner@example.com", reference: "SG-PAID-1" });
  });

  it("stores a verified license and reports active access", async () => {
    const store = memoryStore();
    const state = await applyLicense(store, "token", "a@b.com", 1_000, async (_token, hash) => ({ ...claims, sub: hash ?? claims.sub }));
    expect(state.licenseHighWaterMs).toBe(30 * DAY);
    expect((await entitlementStatus(state, 5_000, async (_token, hash) => ({ ...claims, sub: hash ?? claims.sub }))).status).toBe("active");
  });

  it("keeps paid access when the clock moves backwards", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "token", licenseHighWaterMs: 30 * DAY,
      email: "", emailHash: HASH, reference: "PAY-1", lastOnlineCheckAt: 30 * DAY,
    };
    expect((await entitlementStatus(state, 1, async () => claims)).status).toBe("active");
  });

  it("reports expired when both trial and license are over", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 0,
      email: "", emailHash: "", reference: "", lastOnlineCheckAt: 0,
    };
    expect((await entitlementStatus(state, 10 * DAY, async () => null)).status).toBe("expired");
    expect(saveState(memoryStore(), { ...state, email: "a@b.com" }).email).toBe("a@b.com");
  });

  it("gives 7 days of grace after a subscription expires", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "token", licenseHighWaterMs: 30 * DAY,
      email: "a@b.com", emailHash: HASH, reference: "PAY-1", lastOnlineCheckAt: 30 * DAY,
    };
    const grace = await entitlementStatus(state, 35 * DAY, async () => claims);
    expect(grace.status).toBe("expired");
    expect(grace.graceDaysLeft).toBe(2);
    expect(grace.locked).toBe(false);
    const locked = await entitlementStatus(state, 38 * DAY, async () => claims);
    expect(locked.status).toBe("expired");
    expect(locked.graceDaysLeft).toBe(0);
    expect(locked.locked).toBe(true);
  });

  it("counts down the trial in days", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 0,
      email: "", emailHash: "", reference: "", lastOnlineCheckAt: 0,
    };
    expect((await entitlementStatus(state, 4 * DAY, async () => null)).trialDaysLeft).toBe(3);
  });

  it("ignores an unsigned local expiry", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 365 * DAY,
      email: "", emailHash: "", reference: "", lastOnlineCheckAt: 0,
    };
    expect((await entitlementStatus(state, DAY, async () => null))).toMatchObject({ status: "trial", locked: false });
  });

  it("clamps a future trial start back to the current clock", () => {
    const store = memoryStore();
    expect(loadState(store, 1_000, JSON.stringify({ trialStartedAt: 90 * DAY })).trialStartedAt).toBe(1_000);
  });

  it("locks access when the device clock moves backwards", async () => {
    const state: EntitlementState = {
      trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 0,
      email: "", emailHash: "", reference: "", lastOnlineCheckAt: 0, lastSeenAt: 30 * DAY,
    };
    expect((await entitlementStatus(state, 5 * DAY, async () => null)).locked).toBe(true);
  });
});
