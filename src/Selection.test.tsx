// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectionPopover, type SelectionInfo } from "./Selection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

const colors = [{ name: "Yellow", hex: "#f7cf5b" }];
const info: SelectionInfo = {
  text: "Selected passage",
  range: document.createRange(),
  page: 1, left: 100, right: 200, x: 150, top: 100, bottom: 120,
};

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

const mountPopover = async () => {
  const handlers = { onHighlight: vi.fn(), onAsk: vi.fn(), onQuickDiscuss: vi.fn(), onPin: vi.fn(), onDismiss: vi.fn() };
  await act(async () => {
    root.render(createElement(SelectionPopover, {
      info, stageWidth: 900, stageHeight: 600, colors, current: colors[0].hex, ...handlers,
    }));
  });
  return handlers;
};

const typeInto = async (textarea: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("selection note popover", () => {
  it("lets a click focus the note field while keeping the selection alive for toolbar buttons", async () => {
    await mountPopover();
    const textarea = container.querySelector(".pop-note") as HTMLTextAreaElement;

    const onNote = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    textarea.dispatchEvent(onNote);
    expect(onNote.defaultPrevented).toBe(false);

    const swatch = container.querySelector(".swatch-btn") as HTMLButtonElement;
    const onSwatch = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    swatch.dispatchEvent(onSwatch);
    expect(onSwatch.defaultPrevented).toBe(true);
  });

  it("accepts multi-line notes, grows to a cap and highlights on Enter", async () => {
    const handlers = await mountPopover();
    const textarea = container.querySelector(".pop-note") as HTMLTextAreaElement;
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 320 });

    await act(async () => { textarea.focus(); });
    expect(handlers.onPin).toHaveBeenCalledTimes(1);

    await typeInto(textarea, "First line\nSecond line");
    expect(textarea.value).toBe("First line\nSecond line");
    expect(textarea.style.height).toBe("260px");

    await act(async () => {
      const shifted = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
      textarea.dispatchEvent(shifted);
      expect(shifted.defaultPrevented).toBe(false);
    });
    expect(handlers.onHighlight).not.toHaveBeenCalled();

    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(handlers.onHighlight).toHaveBeenCalledWith(colors[0].hex, "First line\nSecond line");
  });
});
