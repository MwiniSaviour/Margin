export type PaymentKind = "one-time" | "subscription";

export interface CheckoutIntent {
  accessCode: string;
  authorizationUrl: string;
  reference: string;
  amountPesewas: number;
}

export interface DeviceSeat {
  id: string;
  kind: "phone" | "pc";
}

export interface InitializeInput {
  email: string;
  months: number;
  reference: string;
  kind: PaymentKind;
  deviceId?: string;
  deviceKind?: DeviceSeat["kind"];
  affiliateCode?: string;
}

export interface VerifyResult {
  status: string;
  reference: string;
  amountPesewas: number | null;
  license: string | null;
}

export interface PlanSelection {
  kind: "six-months" | "annual" | "custom" | "subscription";
  months: number;
  amountPesewas: number;
}
