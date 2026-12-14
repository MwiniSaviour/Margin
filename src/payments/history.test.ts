import { beforeEach, describe, expect, it, vi } from "vitest";
import { listPurchases, recordPurchase } from "./history";

function stubStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => data.clear(),
  });
}

describe("purchase history", () => {
  beforeEach(() => { stubStorage(); });

  it("keeps purchases on the device and de-duplicates by reference", () => {
    recordPurchase({ reference: "SG-1", email: "a@b.com", kind: "subscription", months: 6, amountPesewas: 3000, at: 1000 });
    recordPurchase({ reference: "SG-1", email: "a@b.com", kind: "subscription", months: 6, amountPesewas: 3000, at: 2000 });
    const history = listPurchases();
    expect(history).toHaveLength(1);
    expect(history[0].at).toBe(2000);
    expect(history[0].amountPesewas).toBe(3000);
  });
});
