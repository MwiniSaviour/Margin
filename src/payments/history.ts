export interface PurchaseRecord {
  reference: string;
  email: string;
  kind: "subscription" | "restore";
  months?: number;
  amountPesewas?: number | null;
  at: number;
}

const KEY = "studyguide:purchase-history";

function valid(value: unknown): value is PurchaseRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<PurchaseRecord>;
  return typeof record.reference === "string" && record.reference.length > 0
    && typeof record.email === "string"
    && (record.kind === "subscription" || record.kind === "restore")
    && typeof record.at === "number" && Number.isFinite(record.at);
}

export function listPurchases(): PurchaseRecord[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(valid).slice(0, 20) : [];
  } catch {
    return [];
  }
}

export function recordPurchase(record: PurchaseRecord) {
  try {
    const history = listPurchases().filter(item => item.reference !== record.reference);
    history.unshift(record);
    localStorage.setItem(KEY, JSON.stringify(history.slice(0, 20)));
  } catch { /* Storage may be unavailable; history is best-effort. */ }
}
