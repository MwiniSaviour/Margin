// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrawingPad } from "./DrawingPad";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface ContextCall { type: string; args: unknown[] }

let root: Root;
let container: HTMLElement;
let onChange: ReturnType<typeof vi.fn<(dataUrl: string | null) => void>>;
let calls: ContextCall[];

function render(value: string | null = null, disabled = false) {
  act(() => {
    root.render(createElement(DrawingPad, { value, onChange, disabled }));
  });
}

function button(name: string) {
  return [...container.querySelectorAll("button")].find(node =>
    node.getAttribute("aria-label") === name || node.textContent?.trim() === name);
}

async function click(name: string) {
  const node = button(name);
  if (!node) throw new Error(`Button not found: ${name}`);
  await act(async () => { node.click(); });
}

function canvas() {
  const node = container.querySelector("canvas");
  if (!node) throw new Error("Canvas not found");
  Object.defineProperty(node, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500, x: 0, y: 0, toJSON: () => ({}) }),
  });
  return node;
}

function pointer(target: HTMLCanvasElement, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 1 });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  target.dispatchEvent(event);
}

function drag(target: HTMLCanvasElement, points: [number, number][]) {
  act(() => {
    const [first, ...rest] = points;
    pointer(target, "pointerdown", first[0], first[1]);
    for (const [x, y] of rest.slice(0, -1)) pointer(target, "pointermove", x, y);
    const last = rest.at(-1) ?? first;
    pointer(target, "pointermove", last[0], last[1]);
    pointer(target, "pointerup", last[0], last[1]);
  });
}

function hasStyle(name: string, value: unknown) {
  return calls.some(call => call.type === `set:${name}` && call.args[0] === value);
}

beforeEach(() => {
  calls = [];
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get(target, prop) {
      if (prop in target) return Reflect.get(target, prop);
      return (...args: unknown[]) => { calls.push({ type: String(prop), args }); };
    },
    set(_target, prop, value) {
      calls.push({ type: `set:${String(prop)}`, args: [value] });
      return true;
    },
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: vi.fn(() => context),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", {
    configurable: true,
    value: vi.fn(() => "data:image/png;base64,drawing"),
  });
  for (const method of ["setPointerCapture", "releasePointerCapture"]) {
    Object.defineProperty(Element.prototype, method, { configurable: true, value: vi.fn() });
  }
  Object.defineProperty(Element.prototype, "hasPointerCapture", { configurable: true, value: vi.fn(() => false) });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onChange = vi.fn();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("DrawingPad", () => {
  it("offers freeform, shape, color, size, history and clear tools in one toolbar", () => {
    render();
    const toolbar = container.querySelector('[role="toolbar"][aria-label="Drawing tools"]');
    expect(toolbar).toBeTruthy();
    for (const name of ["Pencil", "Line", "Arrow", "Rectangle", "Eraser", "Black", "Red", "Blue", "Green", "Small", "Medium", "Large", "Undo", "Redo", "Clear drawing"]) {
      expect(button(name), name).toBeTruthy();
    }
    expect(button("Pencil")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Black")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Large")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Undo")?.hasAttribute("disabled")).toBe(true);
    expect(button("Redo")?.hasAttribute("disabled")).toBe(true);
  });

  it("switches between tools, colors and stroke sizes", async () => {
    render();
    await click("Line");
    expect(button("Line")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Pencil")?.getAttribute("aria-pressed")).toBe("false");
    await click("Red");
    expect(button("Red")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Black")?.getAttribute("aria-pressed")).toBe("false");
    await click("Small");
    expect(button("Small")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Large")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("draws with the chosen shape, color and stroke size", async () => {
    render();
    await click("Rectangle");
    await click("Blue");
    await click("Large");
    drag(canvas(), [[100, 100], [200, 150], [300, 200]]);
    expect(hasStyle("strokeStyle", "#2f7cf6")).toBe(true);
    expect(hasStyle("lineWidth", 7)).toBe(true);
    expect(hasStyle("lineJoin", "round")).toBe(true);
    expect(calls.some(call => call.type === "strokeRect" && call.args.join(",") === "100,100,200,100")).toBe(true);
    expect(onChange).toHaveBeenCalledWith("data:image/png;base64,drawing");
  });

  it("draws arrows with a head and freehand lines point by point", async () => {
    render();
    await click("Arrow");
    await click("Red");
    drag(canvas(), [[100, 100], [300, 200]]);
    const arrowLines = calls.filter(call => call.type === "lineTo").map(call => call.args);
    expect(arrowLines).toContainEqual([300, 200]);
    expect(arrowLines.length).toBeGreaterThanOrEqual(3);
    expect(hasStyle("strokeStyle", "#e5484d")).toBe(true);

    calls = [];
    await click("Pencil");
    drag(canvas(), [[20, 30], [40, 50], [60, 70]]);
    const freehand = calls.filter(call => call.type === "lineTo").map(call => call.args);
    expect(freehand).toContainEqual([40, 50]);
    expect(freehand).toContainEqual([60, 70]);
  });

  it("draws a straight line with the selected color and size", async () => {
    render();
    await click("Line");
    await click("Green");
    await click("Small");
    drag(canvas(), [[50, 60], [250, 160]]);
    calls.length = 0;
    await click("Undo");
    await click("Redo");
    const lineCalls = calls.filter(call => call.type === "lineTo").map(call => call.args);
    expect(lineCalls).toEqual([[250, 160]]);
    expect(hasStyle("strokeStyle", "#2fa36b")).toBe(true);
    expect(hasStyle("lineWidth", 2.5)).toBe(true);
    expect(onChange).toHaveBeenCalledWith("data:image/png;base64,drawing");
  });

  it("waits for a real drag before committing a shape", async () => {
    render();
    await click("Rectangle");
    drag(canvas(), [[100, 100]]);
    expect(onChange).not.toHaveBeenCalled();
    expect(button("Undo")?.hasAttribute("disabled")).toBe(true);
  });

  it("erases with a wider white stroke", async () => {
    render();
    await click("Eraser");
    drag(canvas(), [[80, 80], [160, 160]]);
    expect(hasStyle("strokeStyle", "#ffffff")).toBe(true);
    expect(hasStyle("lineWidth", 21)).toBe(true);
    expect(onChange).toHaveBeenCalledWith("data:image/png;base64,drawing");
  });

  it("undoes, redoes and clears while keeping the history buttons in sync", async () => {
    render();
    const surface = canvas();
    drag(surface, [[50, 50], [100, 100]]);
    expect(onChange).toHaveBeenLastCalledWith("data:image/png;base64,drawing");
    expect(button("Undo")?.hasAttribute("disabled")).toBe(false);

    await click("Undo");
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(button("Undo")?.hasAttribute("disabled")).toBe(true);
    expect(button("Redo")?.hasAttribute("disabled")).toBe(false);

    await click("Redo");
    expect(onChange).toHaveBeenLastCalledWith("data:image/png;base64,drawing");
    expect(button("Redo")?.hasAttribute("disabled")).toBe(true);

    await click("Clear drawing");
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(button("Undo")?.hasAttribute("disabled")).toBe(false);
    expect(button("Redo")?.hasAttribute("disabled")).toBe(true);

    await click("Undo");
    expect(onChange).toHaveBeenLastCalledWith("data:image/png;base64,drawing");
  });

  it("disables drawing and every toolbar control when disabled", () => {
    render(null, true);
    expect(button("Pencil")?.hasAttribute("disabled")).toBe(true);
    expect(button("Red")?.hasAttribute("disabled")).toBe(true);
    expect(button("Clear drawing")?.disabled).toBe(true);
    drag(canvas(), [[10, 10], [50, 50]]);
    expect(onChange).not.toHaveBeenCalled();
  });
});
