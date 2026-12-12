import { describe, expect, it, vi } from "vitest";
import { createCheckoutFlow } from "./checkoutFlow";
import type { CheckoutIntent } from "./types";

const intent: CheckoutIntent = {
  accessCode: "AC123", authorizationUrl: "https://checkout.paystack.com/AC123",
  reference: "SG-1", amountPesewas: 3000,
};
const success = { status: "success", reference: "SG-1", amountPesewas: 3000, license: "token" } as const;

describe("checkout flow", () => {
  it("uses the in-app checkout window when the desktop bridge is present", async () => {
    const openCheckout = vi.fn(async () => ({ ok: true }));
    const inline = vi.fn(async () => true);
    const verify = vi.fn(async () => success);
    const flow = createCheckoutFlow({ openCheckout, inline, verify });
    expect(await flow("pk_test_x", "a@b.com", intent)).toBe(success);
    expect(openCheckout).toHaveBeenCalledWith(intent.authorizationUrl);
    expect(inline).not.toHaveBeenCalled();
    expect(verify).toHaveBeenCalledWith(intent.reference);
  });

  it("falls back to inline checkout outside desktop", async () => {
    const inline = vi.fn(async () => true);
    const verify = vi.fn(async () => success);
    const flow = createCheckoutFlow({ inline, verify });
    expect(await flow("pk_test_x", "a@b.com", intent)).toBe(success);
    expect(inline).toHaveBeenCalledWith("pk_test_x", "a@b.com", intent);
    expect(verify).toHaveBeenCalledWith(intent.reference);
  });

  it("does not verify when checkout was cancelled", async () => {
    const inline = vi.fn(async () => false);
    const verify = vi.fn(async () => success);
    const flow = createCheckoutFlow({ inline, verify });
    expect(await flow("pk_test_x", "a@b.com", intent)).toBeNull();
    expect(verify).not.toHaveBeenCalled();
  });

  it("announces verification after the checkout window closes", async () => {
    const onCheckoutClosed = vi.fn();
    const openCheckout = vi.fn(async () => ({ ok: true }));
    const flow = createCheckoutFlow({
      openCheckout, inline: async () => true, verify: async () => success, onCheckoutClosed,
    });
    await flow("pk_test_x", "a@b.com", intent);
    expect(onCheckoutClosed).toHaveBeenCalledOnce();
  });
});
