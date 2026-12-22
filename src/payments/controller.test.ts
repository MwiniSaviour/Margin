import { describe, expect, it, vi } from "vitest";
import { createPaymentController } from "./controller";
import { createSharedPaymentsApi } from "./sharedApi";
import { loadState, type EntitlementStorage } from "./entitlement";
import type { LicenseClaims } from "./license";
import type { CheckoutIntent, PlanSelection, VerifyResult } from "./types";

const claims: LicenseClaims = {
  iss: "scalmint-payments", aud: "studyguide", product: "studyguide",
  sub: "hash", ref: "SG-1", kind: "one-time", months: 6,
  issuedAt: 0, expiresAt: 180 * 86_400_000, platform: "any",
};

function store(): EntitlementStorage & { values: Record<string, string> } {
  const values: Record<string, string> = {};
  return { values, getItem: key => values[key] ?? null, setItem: (key, value) => { values[key] = value; } };
}

function api(overrides: Partial<CheckoutIntent> = {}) {
  return createSharedPaymentsApi({
    baseUrl: "https://api.test",
    fetch: async (_url, init) => {
      const url = String(_url);
      const request = init?.body ? JSON.parse(String(init.body)) as { reference?: string } : {};
      const intent: CheckoutIntent = {
        accessCode: "AC", authorizationUrl: "https://checkout.paystack.com/AC",
        reference: request.reference ?? "SG-1", amountPesewas: 3000, ...overrides,
      };
      return {
        ok: true, status: 200,
        json: async () => {
          if (url.includes("/initialize")) return { status: true, data: intent };
          if (url.includes("/license")) return { license: "jws" };
          return {};
        },
      } as Response;
    },
  });
}

function verified(overrides: Partial<VerifyResult> = {}): VerifyResult {
  return { status: "success", reference: "SG-1", amountPesewas: 3000, license: "jws", ...overrides };
}

const plan: PlanSelection = { kind: "six-months", months: 6, amountPesewas: 3000 };
const makeReference = () => "SG-1";
const verifyGood = async (_token: string, hash?: string) => ({ ...claims, sub: hash ?? claims.sub });

describe("payment controller", () => {
  it("stores a verified license after checkout", async () => {
    const target = store();
    const result = verified();
    const controller = createPaymentController({
      api: api(), store: target, verify: verifyGood,
      openCheckout: async () => result, now: () => 1, makeReference,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Payment verified");
    expect(loadState(target, 1).licenseToken).toBe("jws");
  });

  it("sends fixed-term plans as one-time payments and subscription only when selected", async () => {
    const initialize = vi.fn(async () => ({
      accessCode: "AC", authorizationUrl: "https://checkout.paystack.com/AC",
      reference: "SG-1", amountPesewas: 3000,
    }));
    const controller = createPaymentController({
      api: { initialize } as unknown as ReturnType<typeof createSharedPaymentsApi>,
      store: store(), verify: verifyGood,
      openCheckout: async () => verified(), now: () => 1, makeReference,
    });
    await controller.pay(plan, "a@b.com");
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({
      kind: "one-time", months: 6, deviceId: expect.any(String), deviceKind: expect.any(String),
    }));
  });

  it("passes the captured affiliate code into checkout initialization", async () => {
    const initialize = vi.fn(async () => ({
      accessCode: "AC", authorizationUrl: "https://checkout.paystack.com/AC",
      reference: "SG-1", amountPesewas: 3000,
    }));
    const controller = createPaymentController({
      api: { initialize } as unknown as ReturnType<typeof createSharedPaymentsApi>,
      store: store(), verify: verifyGood,
      openCheckout: async () => verified(), now: () => 1, makeReference,
      affiliateCode: () => "SCAL-ABCDEFGH",
    });
    await controller.pay(plan, "a@b.com");
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ affiliateCode: "SCAL-ABCDEFGH" }));
  });

  it("sends subscription plans as subscriptions", async () => {
    const initialize = vi.fn(async () => ({
      accessCode: "AC", authorizationUrl: "https://checkout.paystack.com/AC",
      reference: "SG-1", amountPesewas: 500,
    }));
    const controller = createPaymentController({
      api: { initialize } as unknown as ReturnType<typeof createSharedPaymentsApi>,
      store: store(), verify: async (_token, hash) => ({ ...claims, months: 1, sub: hash ?? claims.sub }),
      openCheckout: async () => verified({ amountPesewas: 500 }), now: () => 1, makeReference,
    });
    await controller.pay({ kind: "subscription", months: 1, amountPesewas: 500 }, "a@b.com");
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ kind: "subscription", months: 1 }));
  });

  it("refuses an amount mismatch", async () => {
    const target = store();
    const controller = createPaymentController({
      api: api(), store: target, verify: verifyGood,
      openCheckout: async () => verified({ amountPesewas: 600 }),
      now: () => 1, makeReference,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Amount mismatch");
    expect(loadState(target, 1).licenseToken).toBe("");
  });

  it("refuses a missing verified amount", async () => {
    const target = store();
    const controller = createPaymentController({
      api: api(), store: target, verify: verifyGood,
      openCheckout: async () => verified({ amountPesewas: null }),
      now: () => 1, makeReference,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Amount mismatch");
    expect(loadState(target, 1).licenseToken).toBe("");
  });

  it("refuses a payment for a different reference", async () => {
    const target = store();
    const onPurchase = vi.fn();
    const controller = createPaymentController({
      api: api(), store: target, verify: verifyGood,
      openCheckout: async () => verified({ reference: "SG-OTHER" }),
      onPurchase, now: () => 1, makeReference,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Payment not verified");
    expect(loadState(target, 1).licenseToken).toBe("");
    expect(onPurchase).not.toHaveBeenCalled();
  });

  it("refuses an invalid license returned after payment", async () => {
    const target = store();
    const onPurchase = vi.fn();
    const controller = createPaymentController({
      api: api(), store: target, verify: async () => null,
      openCheckout: async () => verified(), onPurchase, now: () => 1, makeReference,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Payment not verified");
    expect(loadState(target, 1).licenseToken).toBe("");
    expect(onPurchase).not.toHaveBeenCalled();
  });

  it("refuses a license for another reference or plan", async () => {
    const target = store();
    const controller = createPaymentController({
      api: api(), store: target, verify: async (_token, hash) => ({ ...claims, ref: "SG-OTHER", sub: hash ?? claims.sub }),
      openCheckout: async () => verified(), now: () => 1, makeReference,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Payment not verified");
    expect(loadState(target, 1).licenseToken).toBe("");
  });

  it("refuses an invalid plan before starting checkout", async () => {
    const initialize = vi.fn();
    const controller = createPaymentController({
      api: { initialize } as unknown as ReturnType<typeof createSharedPaymentsApi>,
      store: store(), verify: verifyGood,
      openCheckout: async () => verified(), now: () => 1, makeReference,
    });
    expect(await controller.pay({ kind: "six-months", months: 6, amountPesewas: 100 }, "a@b.com")).toBe("Invalid plan");
    expect(initialize).not.toHaveBeenCalled();
  });

  it("restores a license by email and reference", async () => {
    const target = store();
    const controller = createPaymentController({
      api: api(), store: target, verify: verifyGood,
      openCheckout: async () => null, now: () => 1, makeReference,
    });
    expect(await controller.restore("a@b.com", "SG-1")).toBe("License restored");
    expect(loadState(target, 1).licenseHighWaterMs).toBe(180 * 86_400_000);
  });

  it("restores a license with an operator access code", async () => {
    const target = store();
    const license = vi.fn(async () => "jws");
    const controller = createPaymentController({
      api: { license } as unknown as ReturnType<typeof createSharedPaymentsApi>,
      store: target, verify: async (_token, hash) => ({ ...claims, ref: "studyGuide", sub: hash ?? claims.sub }),
      openCheckout: async () => null, now: () => 1, makeReference,
    });
    expect(await controller.restore("a@b.com", "studyGuide")).toBe("License restored");
    expect(license).toHaveBeenCalledWith("a@b.com", "studyGuide", expect.any(Object));
    expect(loadState(target, 1).reference).toBe("studyGuide");
  });

  it("trims whitespace around a restore reference", async () => {
    const target = store();
    const license = vi.fn(async () => "jws");
    const onPurchase = vi.fn();
    const controller = createPaymentController({
      api: { license } as unknown as ReturnType<typeof createSharedPaymentsApi>,
      store: target, verify: verifyGood,
      openCheckout: async () => null, onPurchase, now: () => 1, makeReference,
    });
    expect(await controller.restore(" a@b.com ", "  SG-1  ")).toBe("License restored");
    expect(license).toHaveBeenCalledWith("a@b.com", "SG-1", expect.any(Object));
    expect(onPurchase).toHaveBeenCalledWith(expect.objectContaining({ reference: "SG-1" }));
  });

  it("does not claim restore success when the license is rejected", async () => {
    const target = store();
    const onPurchase = vi.fn();
    const controller = createPaymentController({
      api: api(), store: target, verify: async () => null,
      openCheckout: async () => null, onPurchase, now: () => 1, makeReference,
    });
    expect(await controller.restore("a@b.com", "SG-1")).toBe("Restore failed");
    expect(loadState(target, 1).licenseToken).toBe("");
    expect(onPurchase).not.toHaveBeenCalled();
  });
});
