import { describe, expect, it } from "vitest";
import { readPaymentConfig } from "./config";

const settings = (values: Record<string, string>) => (key: string) => values[key] ?? null;

describe("payment config", () => {
  it("enables only with a valid public key", () => {
    const config = readPaymentConfig(settings({
      "studyguide:payments-api": "https://api.test",
      "studyguide:payments-key": JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }),
      "studyguide:payments-enabled": "1",
    }), {}, { allowLocalOverrides: true });
    expect(config).toMatchObject({ enabled: true, baseUrl: "https://api.test" });
  });

  it("stays disabled without a license key", () => {
    expect(readPaymentConfig(settings({ "studyguide:payments-enabled": "1" }), {}, { allowLocalOverrides: true }).enabled).toBe(false);
  });

  it("ignores renderer-local config overrides by default", () => {
    const config = readPaymentConfig(settings({
      "studyguide:payments-api": "https://attacker.test",
      "studyguide:payments-key": JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }),
      "studyguide:payments-enabled": "1",
    }), {});
    expect(config.enabled).toBe(false);
    expect(config.baseUrl).toBe("https://www.scalmint.com");
  });

  it("defaults to the shared Scalmint host", () => {
    expect(readPaymentConfig(settings({}), {}).baseUrl).toBe("https://www.scalmint.com");
  });
});
