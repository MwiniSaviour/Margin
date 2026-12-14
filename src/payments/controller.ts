import { applyLicense, entitlementStatus, loadState, saveState, type EntitlementStorage } from "./entitlement";
import type { LicenseVerifier } from "./entitlement";
import type { CheckoutIntent, PlanSelection, VerifyResult } from "./types";
import type { PurchaseRecord } from "./history";
import { deviceSeat } from "./device";
import type { createSharedPaymentsApi } from "./sharedApi";

type SharedApi = ReturnType<typeof createSharedPaymentsApi>;

export interface PaymentControllerOptions {
  api: SharedApi;
  store: EntitlementStorage;
  verify: LicenseVerifier;
  openCheckout: (intent: CheckoutIntent, email: string) => Promise<VerifyResult | null>;
  onPurchase?: (record: PurchaseRecord) => void;
  now?: () => number;
}

function newReference(): string {
  return `SG-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
}

export function createPaymentController(options: PaymentControllerOptions) {
  const now = options.now ?? (() => Date.now());
  const state = () => loadState(options.store, now());

  return {
    status() {
      return entitlementStatus(state(), now(), options.verify);
    },
    async pay(plan: PlanSelection, email: string): Promise<string> {
      const reference = newReference();
      const seat = deviceSeat();
      const intent = await options.api.initialize({
        email, months: plan.months, reference, kind: "subscription",
        deviceId: seat.id, deviceKind: seat.kind,
      });
      if (!intent) return "Payment could not start";
      const result = await options.openCheckout(intent, email);
      if (!result || result.status !== "success") return "Payment not verified";
      if (result.amountPesewas !== null && result.amountPesewas !== intent.amountPesewas) return "Amount mismatch";
      if (!result.license) return "Payment not verified";
      const next = await applyLicense(options.store, result.license, email, now(), options.verify);
      saveState(options.store, { ...next, email });
      options.onPurchase?.({ reference, email, kind: "subscription", months: plan.months, amountPesewas: intent.amountPesewas, at: now() });
      return "Payment verified";
    },
    async restore(email: string, reference: string): Promise<string> {
      const license = await options.api.license(email, reference, deviceSeat());
      if (!license) return "Restore failed";
      const next = await applyLicense(options.store, license, email, now(), options.verify);
      saveState(options.store, { ...next, email });
      options.onPurchase?.({ reference, email, kind: "restore", at: now() });
      return "License restored";
    },
  };
}
