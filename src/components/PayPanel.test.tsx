// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PayPanel } from "./PayPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("payment screen", () => {
  it("splits payment cards from a short plan and checkout guide", async () => {
    await act(async () => {
      root.render(createElement(PayPanel, {
        status: "Trial day 1/7",
        message: "Waiting for payment",
        onPay: () => {},
        onRestore: () => {},
        onBack: () => {},
      }));
    });
    expect(container.querySelector(".pay-paper")).not.toBeNull();
    expect(container.querySelector(".pay-brief")).not.toBeNull();
    const brief = container.querySelector(".pay-brief")?.textContent ?? "";
    expect(brief).toContain("Silver");
    expect(brief).toContain("Gold");
    expect(brief).toContain("₵30");
    expect(brief).toContain("₵50");
    expect(brief).toContain("Enter your email");
    expect(brief).toContain("Keep your reference");
    expect(container.querySelector(".pay-panel-head")?.textContent).toContain("SUBSCRIPTION STATUS");
    expect(container.querySelector(".pay-reference-entry")?.textContent).toContain("Already have a subscription or an access code?");
    expect(container.querySelector(".pay-reference-entry button")?.textContent).toContain("Continue with reference");
  });

  it("shows an expired status in red and the saved payment reference", async () => {
    await act(async () => {
      root.render(createElement(PayPanel, {
        status: "Expired",
        detail: "Subscription expired. Renew within 2 days to keep access.",
        reference: "SG-TEST-1",
        message: "Payment verified",
        onPay: () => {},
        onRestore: () => {},
        onBack: () => {},
      }));
    });
    expect(container.querySelector(".pay-status")?.className).toContain("expired");
    expect(container.querySelector(".pay-status-detail")?.textContent).toContain("Renew within 2 days");
    expect(container.querySelector(".pay-reference")?.textContent).toContain("SG-TEST-1");
    expect((container.querySelector('input[placeholder="SG-... or access code"]') as HTMLInputElement).value).toBe("SG-TEST-1");
  });

  it("remembers the email and reference as they are entered", async () => {
    const remember = vi.fn();
    await act(async () => {
      root.render(createElement(PayPanel, {
        status: "Trialing",
        email: "old@example.com",
        reference: "SG-OLD",
        onRemember: remember,
      }));
    });
    const emailInput = container.querySelector('input[type="email"]') as HTMLInputElement;
    const referenceInput = container.querySelector('input[placeholder="SG-... or access code"]') as HTMLInputElement;
    const setValue = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    expect(emailInput.value).toBe("old@example.com");
    await act(async () => { setValue(emailInput, "new@example.com"); });
    await act(async () => { setValue(referenceInput, "SG-NEW"); });
    expect(remember).toHaveBeenCalledWith("new@example.com", "SG-NEW");
  });

  it("does not ask for a referral code", async () => {
    await act(async () => {
      root.render(createElement(PayPanel, {
        status: "Trialing",
        onBack: () => {},
      }));
    });
    expect(container.querySelector('input[placeholder="SCAL-XXXXXXXX"]')).toBeNull();
    expect(container.textContent).not.toContain("Referral code");
  });
});
