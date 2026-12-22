import type { CheckoutIntent, DeviceSeat, InitializeInput, VerifyResult } from "./types";

export interface SharedPaymentsApiOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const body = await response.json() as Record<string, unknown>;
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

export function createSharedPaymentsApi(options: SharedPaymentsApiOptions) {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const request = async (path: string, init: RequestInit = {}) => {
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (!response.ok) return null;
      return await readJson(response);
    } catch {
      return null;
    }
  };

  return {
    async publicKey(): Promise<string | null> {
      const body = await request("/api/payments/public-key");
      const key = body?.key;
      return typeof key === "string" && key.startsWith("pk_") ? key : null;
    },
    async initialize(input: InitializeInput): Promise<CheckoutIntent | null> {
      const body = await request("/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input, product: "studyguide" }),
      });
      const data = body?.data as Record<string, unknown> | undefined;
      if (body?.status !== true || !data) return null;
      const { accessCode, authorizationUrl, reference, amountPesewas } = data;
      if (typeof accessCode !== "string" || typeof authorizationUrl !== "string"
        || typeof reference !== "string" || typeof amountPesewas !== "number") return null;
      if (!Number.isSafeInteger(amountPesewas) || amountPesewas <= 0) return null;
      return { accessCode, authorizationUrl, reference, amountPesewas };
    },
    async verify(reference: string, seat?: DeviceSeat): Promise<VerifyResult | null> {
      const query = new URLSearchParams({ reference });
      if (seat) { query.set("deviceId", seat.id); query.set("deviceKind", seat.kind); }
      const body = await request(`/api/payments/verify?${query.toString()}`);
      if (!body || typeof body.status !== "string") return null;
      return {
        status: body.status,
        reference: typeof body.reference === "string" ? body.reference : reference,
        amountPesewas: typeof body.amountPesewas === "number" ? body.amountPesewas : null,
        license: typeof body.license === "string" ? body.license : null,
      };
    },
    async license(email: string, reference: string, seat?: DeviceSeat): Promise<string | null> {
      const query = new URLSearchParams({ email, reference });
      if (seat) { query.set("deviceId", seat.id); query.set("deviceKind", seat.kind); }
      const body = await request(`/api/payments/license?${query.toString()}`);
      return typeof body?.license === "string" ? body.license : null;
    },
    async licenseKey(): Promise<JsonWebKey | null> {
      const body = await request("/api/payments/license-key");
      return body?.key && typeof body.key === "object" ? body.key as JsonWebKey : null;
    },
  };
}
