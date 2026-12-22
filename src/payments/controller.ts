import { applyLicense, entitlementStatus, loadState, saveState, type EntitlementStorage } from "./entitlement";
import type { LicenseVerifier } from "./entitlement";
import type { CheckoutIntent, PlanSelection, VerifyResult } from "./types";
import type { PurchaseRecord } from "./history";
import { deviceSeat } from "./device";
import { isCheckoutUrlAllowed } from "./checkout";
import { planPricePesewas } from "./pricing";
import type { createSharedPaymentsApi } from "./sharedApi";

type SharedApi = ReturnType<typeof createSharedPaymentsApi>;

export interface PaymentControllerOptions {
  api: SharedApi;
  store: EntitlementStorage;
  verify: LicenseVerifier;
  openCheckout: (intent: CheckoutIntent, email: string) => Promise<VerifyResult | null>;
  onPurchase?: (record: PurchaseRecord) => void;
  now?: () => number;
  makeReference?: () => string;
  affiliateCode?: () => string | null;
}

const PAYMENT_REFERENCE_PATTERN = /^SG-[A-Z0-9-]{1,80}$/;
const ACCESS_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function randomReference(): string {
  let suffix = "";
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      suffix = crypto.randomUUID().slice(0, 6).toUpperCase();
    }
  } catch {}
  if (!suffix) suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `SG-${Date.now().toString(36).toUpperCase()}-${suffix}`;
}

function validEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

export function createPaymentController(options: PaymentControllerOptions) {
  const now = options.now ?? (() => Date.now());
  const makeReference = options.makeReference ?? randomReference;
  const state = () => loadState(options.store, now());

  return {
    status() {
      return entitlementStatus(state(), now(), options.verify);
    },
    async pay(plan: PlanSelection, email: string): Promise<string> {
      const months = Number.isInteger(plan.months) && plan.months >= 1 && plan.months <= 60 ? plan.months : null;
      const expectedAmount = months === null ? null : planPricePesewas(plan.kind, months);
      if (months === null || expectedAmount === null || plan.amountPesewas !== expectedAmount) return "Invalid plan";
      const address = email.trim();
      if (!validEmail(address)) return "A valid email is required";
      const reference = makeReference();
      if (!PAYMENT_REFERENCE_PATTERN.test(reference)) return "Payment could not start";
      const seat = deviceSeat();
      let intent: CheckoutIntent | null;
      try {
        intent = await options.api.initialize({
          email: address, months, reference,
          kind: plan.kind === "subscription" ? "subscription" : "one-time",
          deviceId: seat.id, deviceKind: seat.kind,
          affiliateCode: options.affiliateCode?.() ?? undefined,
        });
      } catch {
        return "Payment could not start";
      }
      if (!intent) return "Payment could not start";
      if (intent.reference !== reference || !isCheckoutUrlAllowed(intent.authorizationUrl)) {
        return "Payment could not start";
      }
      if (!Number.isSafeInteger(intent.amountPesewas) || intent.amountPesewas !== expectedAmount) {
        return "Amount mismatch";
      }
      let result: VerifyResult | null;
      try {
        result = await options.openCheckout(intent, address);
      } catch {
        return "Payment not verified";
      }
      if (!result || result.status !== "success") return "Payment not verified";
      if (result.reference !== reference) return "Payment not verified";
      if (result.amountPesewas !== intent.amountPesewas) return "Amount mismatch";
      if (!result.license) return "Payment not verified";
      let applied;
      try {
        applied = await applyLicense(options.store, result.license, address, now(), options.verify, {
          reference, months,
        });
      } catch {
        return "Payment not verified";
      }
      if (!applied.accepted) return "Payment not verified";
      saveState(options.store, { ...applied.state, email: address });
      options.onPurchase?.({
        reference, email: address, kind: "subscription", months, amountPesewas: intent.amountPesewas, at: now(),
      });
      return "Payment verified";
    },
    async restore(email: string, reference: string): Promise<string> {
      const address = email.trim();
      const code = reference.trim();
      if (!validEmail(address) || !(PAYMENT_REFERENCE_PATTERN.test(code) || ACCESS_CODE_PATTERN.test(code))) {
        return "Restore failed";
      }
      let license: string | null;
      try {
        license = await options.api.license(address, code, deviceSeat());
      } catch {
        return "Restore failed";
      }
      if (!license) return "Restore failed";
      let applied;
      try {
        applied = await applyLicense(options.store, license, address, now(), options.verify, { reference: code });
      } catch {
        return "Restore failed";
      }
      if (!applied.accepted) return "Restore failed";
      saveState(options.store, { ...applied.state, email: address });
      options.onPurchase?.({ reference: code, email: address, kind: "restore", at: now() });
      return "License restored";
    },
  };
}
