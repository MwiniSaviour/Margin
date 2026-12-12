import { useCallback, useEffect, useMemo, useState } from "react";
import { readPaymentConfig } from "./config";
import { pollVerification } from "./checkout";
import { createCheckoutFlow } from "./checkoutFlow";
import { openPaystackInline } from "./inlineCheckout";
import { createPaymentController } from "./controller";
import { loadState, type EntitlementStorage } from "./entitlement";
import { verifyLicense } from "./license";
import { createSharedPaymentsApi } from "./sharedApi";
import type { PlanSelection } from "./types";

const browserStore: EntitlementStorage = {
  getItem: key => { try { return localStorage.getItem(key); } catch { return null; } },
  setItem: (key, value) => { try { localStorage.setItem(key, value); } catch {} },
};

function statusText(status: string, day: number): string {
  if (status === "active") return "Access active";
  if (status === "trial") return `Trial day ${Math.min(7, day)}/7`;
  return "Access expired";
}

export function usePayments() {
  const config = useMemo(() => readPaymentConfig(), []);
  const api = useMemo(() => config.enabled ? createSharedPaymentsApi({ baseUrl: config.baseUrl }) : null, [config]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [access, setAccess] = useState({ status: "trial", trialDay: 1 });

  const controller = useMemo(() => {
    if (!api || !config.licenseKeyJwk) return null;
    const openCheckout = createCheckoutFlow({
      openCheckout: window.studyGuideDesktop?.payments?.openCheckout,
      inline: (key, email, intent) => openPaystackInline(window, key, email, intent),
      verify: reference => pollVerification(reference => api.verify(reference), reference),
      onCheckoutClosed: () => setMessage("Checking payment"),
    });
    return createPaymentController({
      api,
      store: browserStore,
      verify: token => verifyLicense(token, config.licenseKeyJwk!, {
        nowMs: Date.now(), highWaterMs: loadState(browserStore, Date.now()).licenseHighWaterMs,
      }),
      openCheckout: async (intent, email) => {
        const key = await api.publicKey();
        if (!key) return null;
        return openCheckout(key, email, intent);
      },
    });
  }, [api, config]);

  const refresh = useCallback(async () => {
    if (!controller) return;
    const next = await controller.status();
    setAccess({ status: next.status, trialDay: next.trialDay });
    setMessage(current => current || statusText(next.status, next.trialDay));
  }, [controller]);

  useEffect(() => { void refresh(); }, [refresh]);

  const pay = useCallback(async (plan: PlanSelection, email: string) => {
    if (!controller) return;
    setBusy(true);
    setMessage("Waiting for payment");
    const result = await controller.pay(plan, email);
    setMessage(result);
    setBusy(false);
    void refresh();
  }, [controller, refresh]);

  const restore = useCallback(async (email: string, reference: string) => {
    if (!controller) return;
    setBusy(true);
    setMessage("Restoring");
    setMessage(await controller.restore(email, reference));
    setBusy(false);
    void refresh();
  }, [controller, refresh]);

  const status = controller ? statusText(access.status, access.trialDay) : "Payments are not available yet";
  return { enabled: !!controller, status, trialDay: access.trialDay, message, busy, pay, restore };
}
