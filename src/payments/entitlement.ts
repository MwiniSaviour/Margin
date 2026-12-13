import { GRACE_MS, TRIAL_MS, daysUntil, trialDay } from "./pricing";
import type { LicenseClaims } from "./license";

export interface EntitlementStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface EntitlementState {
  trialStartedAt: number;
  licenseToken: string;
  licenseHighWaterMs: number;
  email: string;
  reference: string;
  lastOnlineCheckAt: number;
}

export type AccessStatus = "trial" | "active" | "expired";
export type LicenseVerifier = (token: string) => Promise<LicenseClaims | null>;

const KEY = "studyguide:entitlement";

export function emptyState(): EntitlementState {
  return {
    trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 0,
    email: "", reference: "", lastOnlineCheckAt: 0,
  };
}

export function loadState(store: EntitlementStorage, nowMs: number): EntitlementState {
  try {
    const parsed = JSON.parse(store.getItem(KEY) ?? "null") as Partial<EntitlementState> | null;
    if (parsed && Number.isFinite(parsed.trialStartedAt)) {
      return { ...emptyState(), ...parsed, trialStartedAt: parsed.trialStartedAt ?? nowMs };
    }
  } catch {}
  const state = { ...emptyState(), trialStartedAt: nowMs };
  saveState(store, state);
  return state;
}

export function saveState(store: EntitlementStorage, state: EntitlementState): EntitlementState {
  try { store.setItem(KEY, JSON.stringify(state)); } catch {}
  return state;
}

export async function applyLicense(
  store: EntitlementStorage,
  token: string,
  nowMs: number,
  verify: LicenseVerifier,
): Promise<EntitlementState> {
  const current = loadState(store, nowMs);
  const claims = await verify(token);
  if (!claims) return current;
  return saveState(store, {
    ...current,
    licenseToken: token,
    licenseHighWaterMs: Math.max(current.licenseHighWaterMs, claims.expiresAt),
    reference: claims.ref,
    lastOnlineCheckAt: nowMs,
  });
}

export interface AccessStatusResult {
  status: AccessStatus;
  expiresAt: number;
  trialDay: number;
  trialDaysLeft: number;
  graceDaysLeft: number;
  locked: boolean;
}

export async function entitlementStatus(
  state: EntitlementState,
  nowMs: number,
  verify: LicenseVerifier,
): Promise<AccessStatusResult> {
  let expiresAt = state.licenseHighWaterMs;
  if (state.licenseToken) {
    const claims = await verify(state.licenseToken);
    if (claims) expiresAt = Math.max(expiresAt, claims.expiresAt);
  }
  const day = trialDay(state.trialStartedAt, nowMs);
  const trialDaysLeft = daysUntil(state.trialStartedAt + TRIAL_MS, nowMs);
  if (nowMs <= expiresAt) {
    return { status: "active", expiresAt, trialDay: day, trialDaysLeft, graceDaysLeft: 7, locked: false };
  }
  if (state.licenseToken || expiresAt > 0) {
    const graceUntil = expiresAt + GRACE_MS;
    const graceDaysLeft = daysUntil(graceUntil, nowMs);
    return { status: "expired", expiresAt, trialDay: day, trialDaysLeft, graceDaysLeft, locked: nowMs > graceUntil };
  }
  if (nowMs <= state.trialStartedAt + TRIAL_MS) {
    return { status: "trial", expiresAt, trialDay: day, trialDaysLeft, graceDaysLeft: 0, locked: false };
  }
  return { status: "expired", expiresAt, trialDay: day, trialDaysLeft, graceDaysLeft: 0, locked: true };
}
