import { readSetting } from "../preferences";

export interface PaymentConfig {
  enabled: boolean;
  baseUrl: string;
  licenseKeyJwk: JsonWebKey | null;
}

export interface PaymentEnv {
  VITE_PAYMENTS_SHARED_API_BASE_URL?: string;
  VITE_PAYMENTS_LICENSE_PUBLIC_KEY?: string;
  VITE_PAYMENTS_ENABLED?: string;
}

export interface PaymentConfigOptions {
  allowLocalOverrides?: boolean;
}

export function readPaymentConfig(
  read: (key: string) => string | null = readSetting,
  env: PaymentEnv = import.meta.env as PaymentEnv,
  options: PaymentConfigOptions = {},
): PaymentConfig {
  const local = (key: string) => options.allowLocalOverrides ? read(key) : null;
  const baseUrl = local("studyguide:payments-api")
    || env.VITE_PAYMENTS_SHARED_API_BASE_URL
    || "https://www.scalmint.com";
  const keyText = local("studyguide:payments-key") || env.VITE_PAYMENTS_LICENSE_PUBLIC_KEY || "";
  let licenseKeyJwk: JsonWebKey | null = null;
  try {
    const parsed = JSON.parse(keyText) as JsonWebKey;
    if (parsed && parsed.kty === "EC" && parsed.crv === "P-256" && parsed.x && parsed.y) licenseKeyJwk = parsed;
  } catch {}
  const enabled = licenseKeyJwk !== null
    && (local("studyguide:payments-enabled") === "1" || env.VITE_PAYMENTS_ENABLED === "1");
  return { enabled, baseUrl: baseUrl.replace(/\/+$/, ""), licenseKeyJwk };
}
