import { GRACE_MS, TRIAL_MS, DAY_MS, daysUntil, trialDay } from "./pricing";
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
  options?: { allowExpired?: boolean },
) => Promise<LicenseClaims | null>;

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
    lastSeenAt: nowMs,
  });
}

export async function applyLicense(
  store: EntitlementStorage,
  token: string,
  email: string,
  nowMs: number,
  verify: LicenseVerifier,
): Promise<EntitlementState> {
  const current = loadState(store, nowMs);
  const hash = await emailHash(email);
  const claims = await verify(token, hash);
  if (!claims || !hash || claims.sub !== hash) return current;
  return saveState(store, {
    ...current,
    licenseToken: token,
    licenseHighWaterMs: claims.expiresAt,
    emailHash: hash,
    email,
    reference: claims.ref,
    lastOnlineCheckAt: nowMs,
    lastSeenAt: nowMs,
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

function expired(trialDayValue: number, locked: boolean): AccessStatusResult {
  return { status: "expired", expiresAt: 0, trialDay: trialDayValue, trialDaysLeft: 0, graceDaysLeft: 0, locked };
}

export async function entitlementStatus(
  state: EntitlementState,
  nowMs: number,
  verify: LicenseVerifier,
): Promise<AccessStatusResult> {
  const day = trialDay(state.trialStartedAt, nowMs);
  if (typeof state.lastSeenAt === "number" && state.lastSeenAt > nowMs + DAY_MS) {
    return expired(day, true);
  }
  const hash = isEmailHash(state.emailHash) ? state.emailHash : "";
  const claims = state.licenseToken && hash ? await verify(state.licenseToken, hash) : null;
  if (claims && nowMs <= claims.expiresAt) {
    return {
      status: "active", expiresAt: claims.expiresAt, trialDay: day,
      trialDaysLeft: daysUntil(state.trialStartedAt + TRIAL_MS, nowMs), graceDaysLeft: 7, locked: false,
    };
  }
  const expiredClaims = state.licenseToken && hash
    ? await verify(state.licenseToken, hash, { allowExpired: true })
    : null;
  if (expiredClaims) {
    const graceUntil = expiredClaims.expiresAt + GRACE_MS;
    return {
      status: "expired", expiresAt: expiredClaims.expiresAt, trialDay: day,
      trialDaysLeft: daysUntil(state.trialStartedAt + TRIAL_MS, nowMs),
      graceDaysLeft: daysUntil(graceUntil, nowMs), locked: nowMs > graceUntil,
    };
  }
  if (nowMs <= state.trialStartedAt + TRIAL_MS) {
    return {
      status: "trial", expiresAt: 0, trialDay: day,
      trialDaysLeft: daysUntil(state.trialStartedAt + TRIAL_MS, nowMs), graceDaysLeft: 0, locked: false,
    };
  }
  return expired(day, true);
}
