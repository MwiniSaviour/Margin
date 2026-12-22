import { describe, expect, it, vi } from "vitest";
import { createSharedPaymentsApi } from "./sharedApi";

const json = (body: unknown, ok = true, status = 200) => ({
  ok, status, json: async () => body,
}) as Response;

describe("shared payments API", () => {
  it("initializes a checkout with server-computed pricing fields", async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json({
      status: true, data: { accessCode: "AC", authorizationUrl: "https://paystack.com/x", reference: "SG-1", amountPesewas: 5000 },
    }));
    const api = createSharedPaymentsApi({ baseUrl: "https://api.test", fetch });
    const result = await api.initialize({
      email: "a@b.com", months: 12, reference: "SG-1", kind: "one-time", affiliateCode: "SCAL-ABCDEFGH",
    });
    expect(result).toMatchObject({ accessCode: "AC", reference: "SG-1", amountPesewas: 5000 });
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.test/api/payments/initialize");
    expect(JSON.parse(String(init.body))).toMatchObject({
      email: "a@b.com", months: 12, product: "studyguide", affiliateCode: "SCAL-ABCDEFGH",
    });
  });

  it("returns null when verification fails", async () => {
    const api = createSharedPaymentsApi({ baseUrl: "https://api.test", fetch: async () => json({ status: false }, false, 500) });
    expect(await api.verify("SG-1")).toBeNull();
  });

  it("restores a license by email and reference", async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json({ status: true, license: "jws" }));
    const api = createSharedPaymentsApi({ baseUrl: "https://api.test", fetch });
    expect(await api.license("a@b.com", "SG-1")).toBe("jws");
    expect(fetch.mock.calls[0][0]).toContain("email=a%40b.com");
  });

  it("returns null instead of throwing when the network fails", async () => {
    const api = createSharedPaymentsApi({
      baseUrl: "https://api.test",
      fetch: async () => { throw new Error("offline"); },
    });
    expect(await api.publicKey()).toBeNull();
    expect(await api.initialize({ email: "a@b.com", months: 12, reference: "SG-1", kind: "one-time" })).toBeNull();
    expect(await api.verify("SG-1")).toBeNull();
    expect(await api.license("a@b.com", "SG-1")).toBeNull();
  });
});
