import { describe, expect, it } from "vitest";
import { verifyLicense, type LicenseClaims } from "./license";

const encoder = new TextEncoder();
const base64url = (value: Uint8Array | string) => Buffer.from(value).toString("base64url");

async function keyPair() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return {
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: pair.privateKey,
  };
}

async function sign(claims: LicenseClaims, privateKey: CryptoKey): Promise<string> {
  const header = base64url(JSON.stringify({ alg: "ES256", typ: "JWT" }));
  const payload = base64url(JSON.stringify(claims));
  const input = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, privateKey, encoder.encode(input));
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

const claims: LicenseClaims = {
  iss: "scalmint-payments", aud: "margin", product: "margin",
  sub: "email-hash", ref: "PAY-1", kind: "one-time", months: 1,
  issuedAt: 0, expiresAt: 30 * 86_400_000, platform: "any",
};

describe("license verification", () => {
  it("accepts a correctly signed Margin license", async () => {
    const { publicKey, privateKey } = await keyPair();
    expect(await verifyLicense(await sign(claims, privateKey), publicKey, { nowMs: 1, emailHash: "email-hash" }))
      .toMatchObject({ ref: "PAY-1", months: 1 });
  });

  it("accepts a legacy studyGuide license from the same issuer", async () => {
    const { publicKey, privateKey } = await keyPair();
    const legacy = { ...claims, aud: "studyguide", product: "studyguide" };
    expect(await verifyLicense(await sign(legacy, privateKey), publicKey, { nowMs: 1, emailHash: "email-hash" }))
      .toMatchObject({ ref: "PAY-1", months: 1 });
  });

  it("rejects a tampered payload", async () => {
    const { publicKey, privateKey } = await keyPair();
    const token = await sign(claims, privateKey);
    const parts = token.split(".");
    parts[1] = base64url(JSON.stringify({ ...claims, months: 12 }));
    expect(await verifyLicense(parts.join("."), publicKey, { nowMs: 1, emailHash: "email-hash" })).toBeNull();
  });

  it("rejects a license for another product", async () => {
    const { publicKey, privateKey } = await keyPair();
    expect(await verifyLicense(await sign({ ...claims, product: "flash" }, privateKey), publicKey,
      { nowMs: 1, emailHash: "email-hash" })).toBeNull();
  });

  it("rejects a license without an email binding", async () => {
    const { publicKey, privateKey } = await keyPair();
    expect(await verifyLicense(await sign(claims, privateKey), publicKey, { nowMs: 1 })).toBeNull();
  });

  it("rejects a license for another email", async () => {
    const { publicKey, privateKey } = await keyPair();
    expect(await verifyLicense(await sign(claims, privateKey), publicKey, { nowMs: 1, emailHash: "other" })).toBeNull();
  });
});
