import { GRACE_MS, TRIAL_MS, daysUntil, trialDay } from "./pricing";
import { emailHash, isEmailHash } from "./identity";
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
  emailHash?: string;
  reference: string;
  lastOnlineCheckAt: number;
  lastSeenAt?: number;
}

export type AccessStatus = "trial" | "active" | "expired";
export type LicenseVerifier = (
  token: string,
  emailHash?: string,
  options?: { allowExpired?: boolean; nowMs?: number },
) => Promise<LicenseClaims | null>;

export interface ApplyLicenseResult {
  accepted: boolean;
  state: EntitlementState;
  claims: LicenseClaims | null;
}

const KEY = "studyguide:entitlement";

export function emptyState(): EntitlementState {
  return {
    trialStartedAt: 0, licenseToken: "", licenseHighWaterMs: 0,
    email: "", emailHash: "", reference: "", lastOnlineCheckAt: 0, lastSeenAt: 0,
  };
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function loadState(
  store: EntitlementStorage,
  nowMs: number,
  rawOverride?: string | null,
): EntitlementState {
  let parsed: Partial<EntitlementState> | null = null;
  try {
    parsed = JSON.parse(rawOverride !== undefined ? rawOverride ?? "null" : store.getItem(KEY) ?? "null") as Partial<EntitlementState> | null;
  } catch {}
  const storedLastSeen = finite(parsed?.lastSeenAt, nowMs);
  const state: EntitlementState = {
    trialStartedAt: Math.min(finite(parsed?.trialStartedAt, nowMs), nowMs),
    licenseToken: typeof parsed?.licenseToken === "string" ? parsed.licenseToken : "",
    licenseHighWaterMs: finite(parsed?.licenseHighWaterMs, 0),
    email: typeof parsed?.email === "string" ? parsed.email : "",
    emailHash: isEmailHash(parsed?.emailHash) ? parsed.emailHash : "",
    reference: typeof parsed?.reference === "string" ? parsed.reference : "",
    lastOnlineCheckAt: finite(parsed?.lastOnlineCheckAt, 0),
    lastSeenAt: storedLastSeen,
  };
  if (rawOverride === undefined && storedLastSeen <= nowMs) {
    saveState(store, { ...state, lastSeenAt: nowMs });
    return { ...state, lastSeenAt: nowMs };
  }
  return state;
}

export function saveState(store: EntitlementStorage, state: EntitlementState): EntitlementState {
  try { store.setItem(KEY, JSON.stringify(state)); } catch {}
  return state;
}

export function saveCredentials(
  store: EntitlementStorage,
  email: string,
  reference: string,
  nowMs: number,
): EntitlementState {
  const state = loadState(store, nowMs);
  return saveState(store, {
    ...state,
    email: typeof email === "string" ? email.slice(0, 254) : "",
    reference: typeof reference === "string" ? reference.slice(0, 120) : "",
    lastSeenAt: Math.max(state.lastSeenAt ?? 0, nowMs),
  });
}

export async function applyLicense(
  store: EntitlementStorage,
  token: string,
  email: string,
  nowMs: number,
  verify: LicenseVerifier,
  expected: { reference?: string; months?: number } = {},
): Promise<ApplyLicenseResult> {
  const current = loadState(store, nowMs);
  const hash = await emailHash(email);
  if (!hash) return { accepted: false, state: current, claims: null };
  const claims = await verify(token, hash, { nowMs });
  if (!claims || claims.sub !== hash) return { accepted: false, state: current, claims: null };
  if (expected.reference !== undefined && claims.ref !== expected.reference) {
    return { accepted: false, state: current, claims: null };
  }
  if (expected.months !== undefined && claims.months !== expected.months) {
    return { accepted: false, state: current, claims: null };
  }
  const existing = current.licenseToken && current.emailHash
    ? await verify(current.licenseToken, current.emailHash, { nowMs })
    : null;
  const keepExisting = existing !== null && existing.expiresAt > claims.expiresAt;
  const state = saveState(store, {
    ...current,
    licenseToken: keepExisting ? current.licenseToken : token,
    licenseHighWaterMs: Math.max(
      current.licenseHighWaterMs,
      claims.expiresAt,
      existing?.expiresAt ?? 0,
    ),
    emailHash: hash,
    email,
    reference: keepExisting ? existing.ref : claims.ref,
    lastOnlineCheckAt: nowMs,
    lastSeenAt: Math.max(current.lastSeenAt ?? 0, nowMs),
  });
  return { accepted: true, state, claims };
}

export interface AccessStatusResult {
  status: AccessStatus;
  expiresAt: number;
  trialDay: number;
  trialDaysLeft: number;
  graceDaysLeft: number;
  locked: boolean;
}

function expired(trialDayValue: number, locked: boolean): AccessStatusResult {
  return { status: "expired", expiresAt: 0, trialDay: trialDayValue, trialDaysLeft: 0, graceDaysLeft: 0, locked };
}

export async function entitlementStatus(
  state: EntitlementState,
  nowMs: number,
  verify: LicenseVerifier,
): Promise<AccessStatusResult> {
  const effectiveNow = Math.max(nowMs, finite(state.lastSeenAt, 0));
  const day = trialDay(state.trialStartedAt, effectiveNow);
  const hash = isEmailHash(state.emailHash) ? state.emailHash : "";
  const claims = state.licenseToken && hash
    ? await verify(state.licenseToken, hash, { nowMs: effectiveNow })
    : null;
  if (claims && effectiveNow <= claims.expiresAt) {
    return {
      status: "active", expiresAt: claims.expiresAt, trialDay: day,
      trialDaysLeft: daysUntil(state.trialStartedAt + TRIAL_MS, effectiveNow), graceDaysLeft: 7, locked: false,
    };
  }
  const expiredClaims = state.licenseToken && hash
    ? await verify(state.licenseToken, hash, { allowExpired: true, nowMs: effectiveNow })
    : null;
  if (expiredClaims) {
    const graceUntil = expiredClaims.expiresAt + GRACE_MS;
    return {
      status: "expired", expiresAt: expiredClaims.expiresAt, trialDay: day,
      trialDaysLeft: daysUntil(state.trialStartedAt + TRIAL_MS, effectiveNow),
      graceDaysLeft: daysUntil(graceUntil, effectiveNow), locked: effectiveNow > graceUntil,
    };
  }
  if (effectiveNow <= state.trialStartedAt + TRIAL_MS) {
    return {
      status: "trial", expiresAt: 0, trialDay: day,
      trialDaysLeft: daysUntil(state.trialStartedAt + TRIAL_MS, effectiveNow), graceDaysLeft: 0, locked: false,
    };
  }
  return expired(day, true);
}
