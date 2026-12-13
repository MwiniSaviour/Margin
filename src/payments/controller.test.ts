import { describe, expect, it, vi } from "vitest";
import { createPaymentController } from "./controller";
import { createSharedPaymentsApi } from "./sharedApi";
import { loadState, type EntitlementStorage } from "./entitlement";
import type { LicenseClaims } from "./license";
import type { CheckoutIntent, PlanSelection, VerifyResult } from "./types";

const claims: LicenseClaims = {
  iss: "scalmint-payments", aud: "studyguide", product: "studyguide",
  sub: "hash", ref: "SG-1", kind: "one-time", months: 1,
  issuedAt: 0, expiresAt: 30 * 86_400_000, platform: "any",
};

function store(): EntitlementStorage & { values: Record<string, string> } {
  const values: Record<string, string> = {};
  return { values, getItem: key => values[key] ?? null, setItem: (key, value) => { values[key] = value; } };
}

function api(overrides: Partial<CheckoutIntent> = {}) {
  const intent: CheckoutIntent = {
    accessCode: "AC", authorizationUrl: "https://paystack.test/checkout",
    reference: "SG-1", amountPesewas: 3000, ...overrides,
  };
  return createSharedPaymentsApi({
    baseUrl: "https://api.test",
    fetch: async (_url, init) => ({
      ok: true, status: 200,
      json: async () => {
        const url = String(_url);
        if (url.includes("/initialize")) return { status: true, data: intent };
        if (url.includes("/license")) return { license: "jws" };
        return {};
      },
    }) as Response,
  });
}

const plan: PlanSelection = { kind: "six-months", months: 6, amountPesewas: 3000 };

describe("payment controller", () => {
  it("stores a verified license after checkout", async () => {
    const target = store();
    const result: VerifyResult = { status: "success", reference: "SG-1", amountPesewas: 3000, license: "jws" };
    const controller = createPaymentController({
      api: api(), store: target, verify: async (_token, hash) => ({ ...claims, sub: hash ?? claims.sub }),
      openCheckout: async () => result, now: () => 1,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Payment verified");
    expect(loadState(target, 1).licenseToken).toBe("jws");
  });

  it("sends fixed-term plans as subscriptions without auto-charge", async () => {
    const initialize = vi.fn(async () => ({
      accessCode: "AC", authorizationUrl: "https://paystack.test/checkout",
      reference: "SG-1", amountPesewas: 3000,
    }));
    const controller = createPaymentController({
      api: { initialize } as unknown as ReturnType<typeof createSharedPaymentsApi>,
      store: store(), verify: async (_token, hash) => ({ ...claims, sub: hash ?? claims.sub }),
      openCheckout: async () => ({ status: "success", reference: "SG-1", amountPesewas: 3000, license: "jws" }), now: () => 1,
    });
    await controller.pay(plan, "a@b.com");
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({
      kind: "subscription", months: 6, deviceId: expect.any(String), deviceKind: expect.any(String),
    }));
  });

  it("refuses an amount mismatch", async () => {
    const target = store();
    const controller = createPaymentController({
      api: api(), store: target, verify: async (_token, hash) => ({ ...claims, sub: hash ?? claims.sub }),
      openCheckout: async () => ({ status: "success", reference: "SG-1", amountPesewas: 600, license: "jws" }),
      now: () => 1,
    });
    expect(await controller.pay(plan, "a@b.com")).toBe("Amount mismatch");
    expect(loadState(target, 1).licenseToken).toBe("");
  });

  it("restores a license by email and reference", async () => {
    const target = store();
    const controller = createPaymentController({
      api: api(), store: target, verify: async (_token, hash) => ({ ...claims, sub: hash ?? claims.sub }),
      openCheckout: async () => null, now: () => 1,
    });
    expect(await controller.restore("a@b.com", "SG-1")).toBe("License restored");
    expect(loadState(target, 1).licenseHighWaterMs).toBe(30 * 86_400_000);
  });
});
