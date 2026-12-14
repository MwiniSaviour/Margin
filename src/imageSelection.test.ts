// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildQuickMessages } from "./quickDiscuss";
import { renderRegion, type ImageTarget } from "./ImageViewer";
import type { PDFDocumentProxy } from "./pdf";
import {
  buildImageDocumentText,
  buildTextPassageDocumentText,
  cropRectForRegion,
  displayRectFor,
  isUsableRegion,
  normalizeRegion,
  pageTextFromDocument,
  surroundingPageText,
} from "./imageSelection";

describe("image selection geometry", () => {
  it("normalizes a drag from any direction", () => {
    expect(normalizeRegion({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.3 }))
      .toEqual({ left: 0.2, top: 0.3, right: 0.6, bottom: 0.7 });
  });

  it("clamps a drag that leaves the image", () => {
    expect(normalizeRegion({ x: -0.2, y: 0.1 }, { x: 1.3, y: 0.95 }))
      .toEqual({ left: 0, top: 0.1, right: 1, bottom: 0.95 });
  });

  it("separates clicks from areas worth asking about", () => {
    expect(isUsableRegion({ left: 0.2, top: 0.2, right: 0.2, bottom: 0.2 })).toBe(false);
    expect(isUsableRegion({ left: 0.2, top: 0.2, right: 0.3, bottom: 0.3 })).toBe(true);
  });

  it("maps a normalized region back onto the displayed image", () => {
    expect(displayRectFor(
      { left: 0.25, top: 0.5, right: 0.75, bottom: 0.75 },
      { left: 100, top: 50, width: 400, height: 200 },
    )).toEqual({ left: 200, top: 150, width: 200, height: 50 });
  });
});

describe("crop math", () => {
  it("turns a normalized region into whole-pixel source bounds", () => {
    expect(cropRectForRegion({ left: 0.25, top: 0.5, right: 0.5, bottom: 0.75 }, 800, 600))
      .toEqual({ sx: 200, sy: 300, sw: 200, sh: 150 });
  });

  it("keeps the crop inside the canvas and at least one pixel wide", () => {
    expect(cropRectForRegion({ left: 0, top: 0, right: 1, bottom: 1 }, 1000, 500))
      .toEqual({ sx: 0, sy: 0, sw: 1000, sh: 500 });
    expect(cropRectForRegion({ left: 0.999, top: 0.999, right: 1, bottom: 1 }, 10, 10))
      .toEqual({ sx: 9, sy: 9, sw: 1, sh: 1 });
  });
});

describe("image context payload", () => {
  const region = { left: 0.25, top: 0.1, right: 0.6, bottom: 0.4 };

  it("includes the region coordinates and the page text", () => {
    const text = buildImageDocumentText({ pageNumber: 4, region, pageText: "The membrane controls what enters the cell." });
    expect(text).toContain("page 4");
    expect(text).toContain("left 0.250");
    expect(text).toContain("The membrane controls what enters the cell.");
  });

  it("says plainly when no vision model could see the image", () => {
    const text = buildImageDocumentText({ pageNumber: 4, region, pageText: "Cell diagram." });
    expect(text).toContain("could not be visually interpreted");
    expect(text).not.toMatch(/data:image/);
  });

  it("uses a vision description when one is available", () => {
    const text = buildImageDocumentText({ pageNumber: 4, region, pageText: "Cell diagram.",
      description: "A labeled diagram of a plant cell." });
    expect(text).toContain("A labeled diagram of a plant cell.");
    expect(text).not.toContain("could not be visually interpreted");
  });

  it("says the attached crop is only the selected region", () => {
    const text = buildImageDocumentText({ pageNumber: 4, region, pageText: "Cell diagram.", imageAttached: true });
    expect(text).toContain("attached to the question");
    expect(text).toContain("not the whole page");
    expect(text).toContain("only the selected region");
    expect(text).not.toContain("could not be visually interpreted");
  });

  it("labels the selected page and cites surrounding excerpts", () => {
    const text = buildImageDocumentText({ pageNumber: 4, region, pageText: "Selected page words.",
      surroundingText: "[Page 3]\nPrevious page words.\n\n[Page 5]\nNext page words." });
    expect(text).toContain("[Page 4 — selected page text]\nSelected page words.");
    expect(text).toContain("[Surrounding page text]\n[Page 3]");
    expect(text).toContain("[Page 5]\nNext page words.");
  });

  it("asks about the selected region without putting image bytes in the chat", () => {
    const messages = buildQuickMessages({ text: "", page: 4,
      image: { dataUrl: "data:image/png;base64,AAAA", mime: "image/png", pageNumber: 4, region } });
    expect(messages[0].content).toContain("selected image region");
    expect(messages[0].content).toContain("not the whole page");
    expect(messages[0].content).not.toContain("base64");
  });
});

describe("text passage context payload", () => {
  it("labels the selected text, selected page and surrounding pages", () => {
    const text = buildTextPassageDocumentText({ pageNumber: 3, text: "preliminary",
      pageText: "The revised wording was considered preliminary.",
      surroundingText: "[Page 2]\nEarlier wording.\n\n[Page 4]\nFinal wording." });
    expect(text).toContain("[Selected text - page 3]\npreliminary");
    expect(text).toContain("[Page 3 - selected page text]\nThe revised wording was considered preliminary.");
    expect(text).toContain("[Surrounding page text]\n[Page 2]\nEarlier wording.");
  });

  it("keeps a bounded payload when page text is very long", () => {
    const text = buildTextPassageDocumentText({ pageNumber: 3, text: "preliminary",
      pageText: "word ".repeat(10_000), surroundingText: "[Page 4]\nnext" });
    expect(text.length).toBeLessThanOrEqual(8_000);
    expect(text).toContain("[Selected text - page 3]");
  });
});

describe("surrounding page text", () => {
  const document = "[Page 1]\nFirst page text.\n\n[Page 2]\n\n\n[Page 3]\nSelected page text.\n\n[Page 4]\nFourth page text.\n\n[Page 5]\nFifth page text.\n\n";

  it("takes the nearest readable page on each side, with [Page N] citations", () => {
    const around = surroundingPageText(document, 3);
    expect(around).toContain("[Page 1]\nFirst page text.");
    expect(around).toContain("[Page 4]\nFourth page text.");
    expect(around).not.toContain("[Page 2]");
    expect(around).not.toContain("[Page 5]");
    expect(around.split("[Page ").length - 1).toBe(2);
  });

  it("caps the result to three pages including the selection", () => {
    expect(surroundingPageText(document, 3, 1)).toBe("[Page 1]\nFirst page text.");
  });

  it("skips empty pages when looking for neighbors", () => {
    expect(surroundingPageText(document, 1)).toBe("[Page 3]\nSelected page text.");
  });

  it("returns nothing when there are no readable neighbors", () => {
    expect(surroundingPageText("[Page 1]\nOnly.", 1)).toBe("");
    expect(surroundingPageText(document, 99)).toBe("");
  });

  it("trims long excerpts", () => {
    const long = "[Page 1]\n" + "a".repeat(1400) + "\n\n[Page 2]\nSelected.\n\n";
    const around = surroundingPageText(long, 2);
    expect(around.length).toBeLessThan(1300);
    expect(around.endsWith("…")).toBe(true);
  });
});

describe("page text lookup", () => {
  const document = "[Page 1]\nOne\n\n[Page 2]\nTwo\n\n[Page 10]\nTen\n\n";

  it("returns only the requested page", () => {
    expect(pageTextFromDocument(document, 2)).toBe("Two");
    expect(pageTextFromDocument(document, 10)).toBe("Ten");
  });

  it("returns an empty string when the page has no text block", () => {
    expect(pageTextFromDocument(document, 3)).toBe("");
  });
});

type RenderParams = { canvas: HTMLCanvasElement; viewport: { transform: number[] } };

function fakePage(size: { width: number; height: number }, handlers: {
  onRender?: (params: RenderParams) => void;
  onCancel?: () => void;
  promise?: () => Promise<void>;
} = {}) {
  return {
    rotate: 0,
    getViewport({ scale, rotation, offsetX = 0, offsetY = 0 }: { scale: number; rotation: number; offsetX?: number; offsetY?: number }) {
      return { width: size.width * scale, height: size.height * scale,
        transform: [scale, 0, 0, -scale, offsetX, offsetY] };
    },
    render(params: RenderParams) {
      handlers.onRender?.(params);
      return { cancel: () => handlers.onCancel?.(), promise: handlers.promise?.() ?? Promise.resolve() };
    },
  };
}

function pdfOf(page: unknown): PDFDocumentProxy {
  return { getPage: async () => page } as unknown as PDFDocumentProxy;
}

const targetFor = (region: ImageTarget["region"]): ImageTarget =>
  ({ pageNumber: 1, region, rotation: 0, href: null });

describe("image crop rendering", () => {
  afterEach(() => vi.restoreAllMocks());

  it("renders only the crop with a translated viewport, not an 8x full page", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => ({ drawImage() {} }) as unknown as CanvasRenderingContext2D);
    let rendered: RenderParams | undefined;
    let dimensions: number[] = [];
    const pdf = pdfOf(fakePage({ width: 1000, height: 800 }, {
      onRender: params => { rendered = params; dimensions = [params.canvas.width, params.canvas.height]; },
    }));
    const out = await renderRegion(pdf, targetFor({ left: 0.25, top: 0.25, right: 0.5, bottom: 0.5 }), new AbortController().signal);
    expect(dimensions).toEqual([2000, 1600]);
    expect(rendered!.viewport.transform.slice(4)).toEqual([-2000, -1600]);
    expect([out.width, out.height]).toEqual([2000, 1600]);
    expect(rendered!.canvas.width).toBe(0);
    expect(rendered!.canvas.height).toBe(0);
  });

  it("caps the crop at 12 megapixels", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => ({ drawImage() {} }) as unknown as CanvasRenderingContext2D);
    let dimensions: number[] = [];
    const pdf = pdfOf(fakePage({ width: 10000, height: 10000 }, {
      onRender: params => { dimensions = [params.canvas.width, params.canvas.height]; },
    }));
    const out = await renderRegion(pdf, targetFor({ left: 0, top: 0, right: 1, bottom: 1 }), new AbortController().signal);
    expect(dimensions[0] * dimensions[1]).toBeLessThanOrEqual(12_000_000);
    expect(out.width * out.height).toBeLessThanOrEqual(12_000_000);
  });

  it("cancels the render and releases the canvas when aborted", async () => {
    let cancelled = 0;
    let rendered: RenderParams | undefined;
    let rejectRender: (() => void) | undefined;
    let started!: () => void;
    const rendering = new Promise<void>(resolve => { started = resolve; });
    const pdf = pdfOf(fakePage({ width: 1000, height: 800 }, {
      onRender: params => { rendered = params; started(); },
      onCancel: () => { cancelled++; rejectRender?.(); },
      promise: () => new Promise<void>((_, reject) => { rejectRender = () => reject(new Error("Rendering cancelled")); }),
    }));
    const controller = new AbortController();
    const pending = renderRegion(pdf, targetFor({ left: 0, top: 0, right: 0.5, bottom: 0.5 }), controller.signal);
    await rendering;
    controller.abort();
    await expect(pending).rejects.toThrow(/abort|cancel/i);
    expect(cancelled).toBe(1);
    expect(rendered!.canvas.width).toBe(0);
    expect(rendered!.canvas.height).toBe(0);
  });

  it("refuses an already-aborted render before asking pdf.js for a page", async () => {
    let pages = 0;
    const pdf = { getPage: async () => { pages++; return fakePage({ width: 1000, height: 800 }); } } as unknown as PDFDocumentProxy;
    const controller = new AbortController();
    controller.abort();
    await expect(renderRegion(pdf, targetFor({ left: 0, top: 0, right: 1, bottom: 1 }), controller.signal)).rejects.toThrow();
    expect(pages).toBe(0);
  });
});
