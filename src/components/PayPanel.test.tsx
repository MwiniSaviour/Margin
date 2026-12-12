// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    expect(brief).toContain("GH30");
    expect(brief).toContain("GH50");
    expect(brief).toContain("Enter your email");
    expect(brief).toContain("Save your reference");
  });
});
