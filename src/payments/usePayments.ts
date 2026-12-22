import { useCallback, useEffect, useMemo, useState } from "react";
import { readPaymentConfig } from "./config";
import { pollVerification } from "./checkout";
import { createCheckoutFlow } from "./checkoutFlow";
import { openPaystackInline } from "./inlineCheckout";
import { createPaymentController } from "./controller";
import { loadState, saveCredentials, type AccessStatusResult, type EntitlementStorage } from "./entitlement";
import { verifyLicense } from "./license";
import { createSharedPaymentsApi } from "./sharedApi";
import { deviceSeat } from "./device";
import { recordPurchase } from "./history";
import {
  captureAffiliateCode,
  currentAffiliateCode,
  saveAffiliateCode,
  type AffiliateStore,
} from "./affiliate";
import type { PlanSelection } from "./types";

const browserStore: EntitlementStorage = {
  getItem: key => { try { return localStorage.getItem(key); } catch { return null; } },
  setItem: (key, value) => { try { localStorage.setItem(key, value); } catch {} },
};

const browserAffiliateStore: AffiliateStore = {
  getItem: key => { try { return localStorage.getItem(key); } catch { return null; } },
  setItem: (key, value) => { try { localStorage.setItem(key, value); } catch {} },
  removeItem: key => { try { localStorage.removeItem(key); } catch {} },
};

const initialAccess: AccessStatusResult = {
  status: "trial", expiresAt: 0, trialDay: 1,
  trialDaysLeft: 7, graceDaysLeft: 0, locked: false,
};

function days(count: number): string {
  return `${count} day${count === 1 ? "" : "s"}`;
}

function statusText(access: AccessStatusResult | null, enabled: boolean): string {
  if (!access) return enabled ? "Checking access" : "Payments are not available yet";
  if (access.status === "active") return "Plan Active";
  if (access.status === "trial") return "Trialing";
  return "Expired";
}

function statusDetail(access: AccessStatusResult | null): string {
  if (!access) return "Check back when payments are available.";
  if (access.status === "active") {
    const left = Math.max(0, Math.ceil((access.expiresAt - Date.now()) / 86_400_000));
    return `Your subscription expires in ${days(left)}.`;
  }
  if (access.status === "trial") {
    return `Your trial ends in ${days(access.trialDaysLeft)}.`;
  }
  if (access.locked) return "Your subscription expired. Pay to restore access.";
  return `Your subscription expired. Renew within ${days(access.graceDaysLeft)}.`;
}

export function usePayments() {
  const config = useMemo(() => readPaymentConfig(), []);
  const api = useMemo(() => config.enabled ? createSharedPaymentsApi({ baseUrl: config.baseUrl }) : null, [config]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [access, setAccess] = useState<AccessStatusResult | null>(null);
  const affiliateRef = useMemo(() => (
    typeof window === "undefined" ? null : captureAffiliateCode(window.location.search, browserAffiliateStore)
  ), []);

  const controller = useMemo(() => {
    if (!api || !config.licenseKeyJwk) return null;
    const openCheckout = createCheckoutFlow({
      openCheckout: window.studyGuideDesktop?.payments?.openCheckout,
      inline: (key, email, intent) => openPaystackInline(window, key, email, intent),
      verify: reference => pollVerification(current => api.verify(current, deviceSeat()), reference),
      onCheckoutClosed: () => setMessage("Checking payment"),
    });
    return createPaymentController({
      api,
      store: browserStore,
      verify: (token, hash, options) => verifyLicense(token, config.licenseKeyJwk!, {
        nowMs: options?.nowMs ?? Date.now(), emailHash: hash, allowExpired: options?.allowExpired,
      }),
      openCheckout: async (intent, email) => {
        const key = await api.publicKey();
        if (!key) return null;
        return openCheckout(key, email, intent);
      },
      onPurchase: recordPurchase,
      affiliateCode: () => currentAffiliateCode(browserAffiliateStore),
    });
  }, [api, config, affiliateRef]);

  const remember = useCallback((email: string, reference: string) => {
    saveCredentials(browserStore, email, reference, Date.now());
  }, []);

  const rememberAffiliate = useCallback((code: string) => {
    saveAffiliateCode(browserAffiliateStore, code);
  }, []);

  const refresh = useCallback(async () => {
    if (!controller) return;
    setAccess(await controller.status());
  }, [controller]);

  useEffect(() => { void refresh(); }, [refresh]);

  const pay = useCallback(async (plan: PlanSelection, email: string) => {
    if (!controller) return;
    setBusy(true);
    setMessage("Waiting for payment");
    try {
      setMessage(await controller.pay(plan, email));
    } catch {
      setMessage("Payment could not be verified yet");
    } finally {
      setBusy(false);
      void refresh();
    }
  }, [controller, refresh]);

  const restore = useCallback(async (email: string, reference: string) => {
    if (!controller) return;
    setBusy(true);
    setMessage("Restoring");
    try {
      setMessage(await controller.restore(email, reference));
    } catch {
      setMessage("Restore failed");
    } finally {
      setBusy(false);
      void refresh();
    }
  }, [controller, refresh]);

  const current = controller ? access ?? initialAccess : null;
  return {
    enabled: !!controller,
    status: statusText(current, !!controller),
    detail: statusDetail(current),
    ready: !!controller && access !== null,
    locked: current?.locked ?? false,
    trialDaysLeft: current?.trialDaysLeft ?? 7,
    email: loadState(browserStore, Date.now()).email,
    reference: loadState(browserStore, Date.now()).reference,
    affiliateCode: currentAffiliateCode(browserAffiliateStore) ?? affiliateRef ?? undefined,
    message, busy, pay, restore, remember, rememberAffiliate,
  };
}
