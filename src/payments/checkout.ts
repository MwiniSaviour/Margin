import type { VerifyResult } from "./types";

const ALLOWED_ORIGINS = new Set([
  "https://api.paystack.co",
  "https://checkout.paystack.com",
  "https://js.paystack.co",
  "https://scaldive.scalmint.com",
  "https://flash.scalmint.com",
  "https://www.scalmint.com",
  "https://scalmint.com",
]);

export function isCheckoutUrlAllowed(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && ALLOWED_ORIGINS.has(parsed.origin);
  } catch {
    return false;
  }
}

export async function pollVerification(
  verify: (reference: string) => Promise<VerifyResult | null>,
  reference: string,
  attempts = 30,
  delayMs = 2000,
): Promise<VerifyResult | null> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let result: VerifyResult | null = null;
    try {
      result = await verify(reference);
    } catch {
      result = null;
    }
    if (result && result.status !== "pending") return result;
    if (attempt + 1 < attempts && delayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  return null;
}
