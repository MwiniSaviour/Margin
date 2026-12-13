export type PlanKind = "six-months" | "annual" | "custom" | "subscription";

export const DAY_MS = 86_400_000;
export const MONTH_MS = 30 * DAY_MS;
export const TRIAL_MS = 7 * DAY_MS;
export const GRACE_MS = 7 * DAY_MS;
export const MONTH_PRICE_PESEWAS = 500;
export const SILVER_PRICE_PESEWAS = 3000;
export const ANNUAL_PRICE_PESEWAS = 5000;

export function monthsToPricePesewas(months: number): number {
  const count = Math.max(0, Math.floor(months));
  if (count === 6) return SILVER_PRICE_PESEWAS;
  if (count === 12) return ANNUAL_PRICE_PESEWAS;
  return count * MONTH_PRICE_PESEWAS;
}

export function planPricePesewas(kind: PlanKind, months = 1): number {
  if (kind === "six-months") return SILVER_PRICE_PESEWAS;
  if (kind === "annual") return ANNUAL_PRICE_PESEWAS;
  if (kind === "custom") return monthsToPricePesewas(months);
  return MONTH_PRICE_PESEWAS;
}

export function extendExpiry(expiryMs: number, months: number, nowMs: number): number {
  return Math.max(expiryMs, nowMs) + Math.max(0, Math.floor(months)) * MONTH_MS;
}

export function validityRange(months: number, fromMs = Date.now()): string {
  const from = new Date(fromMs).toISOString().slice(0, 10);
  const to = new Date(fromMs + Math.max(0, Math.floor(months)) * MONTH_MS).toISOString().slice(0, 10);
  return `${from} – ${to}`;
}

export function trialDay(firstLaunchMs: number, nowMs: number): number {
  if (!Number.isFinite(firstLaunchMs) || firstLaunchMs < 0) return 8;
  return Math.min(8, Math.floor(Math.max(0, nowMs - firstLaunchMs) / DAY_MS) + 1);
}

export function daysUntil(endMs: number, nowMs: number): number {
  if (!Number.isFinite(endMs)) return 0;
  return Math.max(0, Math.ceil((endMs - nowMs) / DAY_MS));
}
