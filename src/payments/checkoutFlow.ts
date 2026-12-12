import { isCheckoutUrlAllowed } from "./checkout";
import type { CheckoutIntent, VerifyResult } from "./types";

export interface CheckoutFlowOptions {
  openCheckout?: (url: string) => Promise<{ ok: boolean }>;
  inline: (key: string, email: string, intent: CheckoutIntent) => Promise<boolean>;
  verify: (reference: string) => Promise<VerifyResult | null>;
  onCheckoutClosed?: () => void;
}

export function createCheckoutFlow(options: CheckoutFlowOptions) {
  return async function openCheckout(key: string, email: string, intent: CheckoutIntent): Promise<VerifyResult | null> {
    if (options.openCheckout) {
      if (!isCheckoutUrlAllowed(intent.authorizationUrl)) return null;
      const opened = await options.openCheckout(intent.authorizationUrl);
      if (!opened.ok) return null;
    } else if (!(await options.inline(key, email, intent))) {
      return null;
    }
    options.onCheckoutClosed?.();
    return options.verify(intent.reference);
  };
}
