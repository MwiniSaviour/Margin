export interface LicenseClaims {
  iss: string;
  aud: string;
  product: string;
  sub: string;
  ref: string;
  kind: "one-time" | "subscription";
  months: number;
  issuedAt: number;
  expiresAt: number;
  platform: "any";
}

export interface LicenseVerificationOptions {
  nowMs: number;
  emailHash?: string;
  allowExpired?: boolean;
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function isClaims(value: unknown): value is LicenseClaims {
  if (!value || typeof value !== "object") return false;
  const claim = value as Partial<LicenseClaims>;
  return claim.iss === "scalmint-payments"
    && (claim.aud === "margin" || claim.aud === "studyguide")
    && claim.product === claim.aud && claim.platform === "any"
    && typeof claim.sub === "string" && claim.sub.length > 0
    && typeof claim.ref === "string" && claim.ref.length > 0
    && (claim.kind === "one-time" || claim.kind === "subscription")
    && Number.isSafeInteger(claim.months) && (claim.months ?? 0) > 0 && (claim.months ?? 61) <= 60
    && Number.isFinite(claim.issuedAt) && Number.isFinite(claim.expiresAt)
    && (claim.expiresAt ?? 0) > (claim.issuedAt ?? 0);
}

export async function verifyLicense(
  token: string,
  publicKeyJwk: JsonWebKey,
  options: LicenseVerificationOptions,
): Promise<LicenseClaims | null> {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0]))) as { alg?: string };
    if (header.alg !== "ES256") return null;
    const claims = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[1]))) as unknown;
    if (!isClaims(claims)) return null;
    if (!options.emailHash || claims.sub !== options.emailHash) return null;
    const key = await crypto.subtle.importKey("jwk", publicKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, key,
      decodeBase64Url(parts[2]) as BufferSource, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!valid) return null;
    if (!options.allowExpired && options.nowMs > claims.expiresAt) return null;
    return { ...claims };
  } catch {
    return null;
  }
}
