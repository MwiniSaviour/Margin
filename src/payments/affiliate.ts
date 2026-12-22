export const AFFILIATE_TTL_MS = 30 * 86_400_000;
const KEY = "studyguide:affiliate-ref";
const CODE_PATTERN = /^SCAL-[A-Z0-9]{8}$/;

export interface AffiliateStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

interface StoredAffiliate {
  code: string;
  expiresAt: number;
}

export function normalizeAffiliateCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}

export function currentAffiliateCode(store: AffiliateStore, nowMs = Date.now()): string | null {
  try {
    const raw = store.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAffiliate>;
    const code = normalizeAffiliateCode(parsed.code);
    if (!code || typeof parsed.expiresAt !== "number" || !Number.isFinite(parsed.expiresAt)) return null;
    return parsed.expiresAt > nowMs ? code : null;
  } catch {
    return null;
  }
}

export function saveAffiliateCode(store: AffiliateStore, value: unknown, nowMs = Date.now()): string | null {
  const code = normalizeAffiliateCode(value);
  if (!code) {
    try {
      if (store.removeItem) store.removeItem(KEY);
      else store.setItem(KEY, "");
    } catch {}
    return null;
  }
  try {
    store.setItem(KEY, JSON.stringify({ code, expiresAt: nowMs + AFFILIATE_TTL_MS } satisfies StoredAffiliate));
  } catch {}
  return code;
}

export function captureAffiliateCode(search: string, store: AffiliateStore, nowMs = Date.now()): string | null {
  try {
    const fromUrl = normalizeAffiliateCode(new URLSearchParams(search).get("ref"));
    if (fromUrl) return saveAffiliateCode(store, fromUrl, nowMs);
  } catch {}
  return currentAffiliateCode(store, nowMs);
}
