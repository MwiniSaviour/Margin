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

function buttonStartingWith(prefix: string) {
  return [...container.querySelectorAll("button")].find(node =>
    node.getAttribute("aria-label")?.startsWith(prefix));
}

function panel(label: "Choose shape" | "Choose color") {
  return container.querySelector(`[role="group"][aria-label="${label}"]`);
}

async function click(name: string) {
  const node = button(name);
  if (!node) throw new Error(`Button not found: ${name}`);
  await act(async () => { node.click(); });
}

async function openPicker(kind: "Shape" | "Color") {
  const node = buttonStartingWith(`${kind}: `);
  if (!node) throw new Error(`Picker trigger not found: ${kind}`);
  await act(async () => { node.click(); });
}

async function chooseShape(name: string) {
  await openPicker("Shape");
  await click(name);
}

async function chooseColor(name: string) {
  await openPicker("Color");
  await click(name);
}

async function typeText(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressKey(target: EventTarget, key: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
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
  it("keeps the toolbar compact with shape and color pickers", () => {
    render();
    const toolbar = container.querySelector('[role="toolbar"][aria-label="Drawing tools"]');
    expect(toolbar).toBeTruthy();
    for (const name of ["Pencil", "Text label", "Eraser", "Small", "Medium", "Large", "Undo", "Redo", "Clear drawing"]) {
      expect(button(name), name).toBeTruthy();
    }
    expect(button("Pencil")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Text label")?.getAttribute("aria-pressed")).toBe("false");
    expect(button("Large")?.getAttribute("aria-pressed")).toBe("true");
    expect(buttonStartingWith("Shape: ")?.getAttribute("aria-label")).toBe("Shape: Rectangle");
    expect(buttonStartingWith("Color: ")?.getAttribute("aria-label")).toBe("Color: Black");
    expect(panel("Choose shape")).toBeNull();
    expect(panel("Choose color")).toBeNull();
    expect(button("Circle")).toBeFalsy();
    expect(container.querySelector(".drawing-color-btn")).toBeNull();
    expect(button("Undo")?.hasAttribute("disabled")).toBe(true);
    expect(button("Redo")?.hasAttribute("disabled")).toBe(true);
  });

  it("opens the color picker, selects a color and shows it on the toolbar", async () => {
    render();
    await openPicker("Color");
    expect(panel("Choose color")).toBeTruthy();
    for (const name of ["Black", "Red", "Blue", "Green"]) expect(button(name), name).toBeTruthy();
    expect(button("Black")?.getAttribute("aria-pressed")).toBe("true");
    await click("Red");
    expect(panel("Choose color")).toBeNull();
    expect(buttonStartingWith("Color: ")?.getAttribute("aria-label")).toBe("Color: Red");
    expect(button("Red")).toBeFalsy();
    drag(canvas(), [[10, 10], [40, 40]]);
    expect(hasStyle("strokeStyle", "#e5484d")).toBe(true);
  });

  it("opens the shape picker, shows the active shape and draws circles and ellipses", async () => {
    render();
    await openPicker("Shape");
    expect(panel("Choose shape")).toBeTruthy();
    for (const name of ["Line", "Arrow", "Rectangle", "Circle", "Ellipse"]) expect(button(name), name).toBeTruthy();
    expect(button("Rectangle")?.getAttribute("aria-pressed")).toBe("true");
    await click("Circle");
    expect(panel("Choose shape")).toBeNull();
    expect(buttonStartingWith("Shape: ")?.getAttribute("aria-label")).toBe("Shape: Circle");
    expect(buttonStartingWith("Shape: ")?.getAttribute("aria-pressed")).toBe("true");
    const surface = canvas();
    expect(surface.getAttribute("data-tool")).toBe("circle");
    drag(surface, [[100, 100], [200, 200], [300, 300]]);
    const arc = calls.filter(call => call.type === "arc").at(-1);
    expect(arc?.args.slice(0, 3)).toEqual([200, 200, 100]);
    expect(calls.some(call => call.type === "stroke")).toBe(true);
    expect(onChange).toHaveBeenCalledWith("data:image/png;base64,drawing");

    await chooseShape("Ellipse");
    calls = [];
    drag(surface, [[100, 100], [300, 200]]);
    const ellipse = calls.filter(call => call.type === "ellipse").at(-1);
    expect(ellipse?.args.slice(0, 5)).toEqual([200, 150, 100, 50, 0]);
    expect(calls.some(call => call.type === "stroke")).toBe(true);
  });

  it("closes the shape and color pickers with Escape or an outside click", async () => {
    render();
    await openPicker("Color");
    expect(panel("Choose color")).toBeTruthy();
    await pressKey(document, "Escape");
    expect(panel("Choose color")).toBeNull();
    await openPicker("Shape");
    expect(panel("Choose shape")).toBeTruthy();
    await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(panel("Choose shape")).toBeNull();
  });

  it("switches between tools, colors and stroke sizes", async () => {
    render();
    await chooseShape("Line");
    expect(buttonStartingWith("Shape: ")?.getAttribute("aria-label")).toBe("Shape: Line");
    expect(buttonStartingWith("Shape: ")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Pencil")?.getAttribute("aria-pressed")).toBe("false");
    await chooseColor("Blue");
    expect(buttonStartingWith("Color: ")?.getAttribute("aria-label")).toBe("Color: Blue");
    await click("Small");
    expect(button("Small")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Large")?.getAttribute("aria-pressed")).toBe("false");
    await click("Pencil");
    expect(button("Pencil")?.getAttribute("aria-pressed")).toBe("true");
    expect(buttonStartingWith("Shape: ")?.getAttribute("aria-pressed")).toBe("false");
    expect(buttonStartingWith("Shape: ")?.getAttribute("aria-label")).toBe("Shape: Line");
  });

  it("draws with the chosen shape, color and stroke size", async () => {
    render();
    await chooseShape("Rectangle");
    await chooseColor("Blue");
    await click("Large");
    drag(canvas(), [[100, 100], [200, 150], [300, 200]]);
    expect(hasStyle("strokeStyle", "#2f7cf6")).toBe(true);
    expect(hasStyle("lineWidth", 7)).toBe(true);
    expect(hasStyle("lineJoin", "round")).toBe(true);
    expect(calls.some(call => call.type === "strokeRect" && call.args.join(",") === "100,100,200,100")).toBe(true);
    expect(onChange).toHaveBeenCalledWith("data:image/png;base64,drawing");
  });

  it("adds a text label at the click point with the selected color and text size", async () => {
    render();
    await chooseColor("Red");
    await click("Medium");
    await click("Text label");
    expect(button("Text label")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Pencil")?.getAttribute("aria-pressed")).toBe("false");
    const surface = canvas();
    expect(surface.getAttribute("data-tool")).toBe("text");
    act(() => { pointer(surface, "pointerdown", 120, 140); });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Label text"]');
    expect(input).toBeTruthy();
    if (!input) throw new Error("Text input not found");
    await typeText(input, "Nucleus");
    expect(input.value).toBe("Nucleus");
    await pressKey(input, "Enter");
    expect(container.querySelector('input[aria-label="Label text"]')).toBeNull();
    expect(calls.find(call => call.type === "fillText")?.args).toEqual(["Nucleus", 120, 140]);
    expect(hasStyle("fillStyle", "#e5484d")).toBe(true);
    expect(hasStyle("textBaseline", "top")).toBe(true);
    expect(calls.some(call => call.type === "set:font" && String(call.args[0]).includes("24px"))).toBe(true);
    expect(onChange).toHaveBeenCalledWith("data:image/png;base64,drawing");
    calls = [];
    await click("Undo");
    expect(calls.some(call => call.type === "fillText")).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("cancels a label on Escape and ignores empty labels", async () => {
    render();
    await click("Text label");
    const surface = canvas();
    act(() => { pointer(surface, "pointerdown", 40, 50); });
    let input = container.querySelector<HTMLInputElement>('input[aria-label="Label text"]');
    if (!input) throw new Error("Text input not found");
    await typeText(input, "Temporary");
    await pressKey(input, "Escape");
    expect(container.querySelector('input[aria-label="Label text"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    act(() => { pointer(surface, "pointerdown", 60, 70); });
    input = container.querySelector<HTMLInputElement>('input[aria-label="Label text"]');
    if (!input) throw new Error("Text input did not reopen");
    await pressKey(input, "Enter");
    expect(container.querySelector('input[aria-label="Label text"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("draws arrows with a head and freehand lines point by point", async () => {
    render();
    await chooseShape("Arrow");
    await chooseColor("Red");
    const surface = canvas();
    drag(surface, [[100, 100], [300, 200]]);
    const arrowLines = calls.filter(call => call.type === "lineTo").map(call => call.args);
    expect(arrowLines).toContainEqual([300, 200]);
    expect(arrowLines.length).toBeGreaterThanOrEqual(3);
    expect(hasStyle("strokeStyle", "#e5484d")).toBe(true);

    calls = [];
    await click("Pencil");
    drag(surface, [[20, 30], [40, 50], [60, 70]]);
    const freehand = calls.filter(call => call.type === "lineTo").map(call => call.args);
    expect(freehand).toContainEqual([40, 50]);
    expect(freehand).toContainEqual([60, 70]);
  });

  it("draws a straight line with the selected color and size", async () => {
    render();
    await chooseShape("Line");
    await chooseColor("Green");
    await click("Small");
    const surface = canvas();
    drag(surface, [[50, 60], [250, 160]]);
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
    await chooseShape("Rectangle");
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
    for (const name of ["Pencil", "Text label", "Eraser", "Shape: Rectangle", "Color: Black", "Small", "Medium", "Large", "Undo", "Redo", "Clear drawing"]) {
      expect(button(name)?.hasAttribute("disabled"), name).toBe(true);
    }
    expect(panel("Choose shape")).toBeNull();
    expect(panel("Choose color")).toBeNull();
    drag(canvas(), [[10, 10], [50, 50]]);
    expect(onChange).not.toHaveBeenCalled();
  });
});
