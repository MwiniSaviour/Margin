// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ExamQuestion } from "./examSchema";
import type { ScoreRoute } from "./scoreRouting";
import {
  MAX_REFERENCE_DIAGRAM_ELEMENTS,
  MAX_REFERENCE_DIAGRAM_SOURCE_CHARS,
  MAX_REFERENCE_DIAGRAM_TEXT_CHARS,
  diagramImagesFor,
  normalizeReferenceDiagrams,
  referenceDiagramCorrectionPrompt,
  referenceDiagramMessages,
  referenceDiagramPrompt,
  referenceDiagramRoute,
  validateReferenceDiagram,
} from "./referenceDiagram";

function svg(body: string, attrs = `viewBox="0 0 1000 720"`): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
}

const drawing: ExamQuestion = {
  id: "question-1",
  kind: "drawing",
  section: "practical",
  prompt: "Draw and label a plant cell.",
  page: 4,
  source: "A plant cell has a cell wall, a large vacuole and chloroplasts. (p. 4)",
  marks: 20,
  answer: "SECRET MODEL ANSWER THAT MUST NOT BE COPIED INTO THE PROMPT",
  explanation: "A plant cell has a rigid cell wall outside the membrane.",
  rubricId: "drawing-biology",
  labelsRequired: true,
};

describe("reference diagram SVG validation", () => {
  it("accepts a simple labelled SVG and normalizes its root for responsive rendering", () => {
    const raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 720" width="1200" height="900" preserveAspectRatio="xMidYMid meet">
      <title>Plant cell</title>
      <rect x="0" y="0" width="1000" height="720" fill="#ffffff" />
      <g transform="translate(20 30)">
        <ellipse cx="300" cy="260" rx="180" ry="120" fill="#e8f4ff" stroke="#1f3a5f" stroke-width="4" />
        <path d="M 150 260 L 450 260" fill="none" stroke="#1f3a5f" stroke-width="2" />
        <polygon points="500,300 540,280 520,320" fill="#2f7d32" />
        <text x="480" y="250" font-family="Arial, sans-serif" font-size="24" fill="#111111">Cell wall</text>
      </g>
    </svg>`;

    const result = validateReferenceDiagram(raw, { labelsRequired: true });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.width).toBe(1000);
    expect(result.height).toBe(720);
    expect(result.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(result.svg).toContain('viewBox="0 0 1000 720"');
    expect(result.svg).toContain('width="1000"');
    expect(result.svg).toContain('height="720"');
    expect(result.svg).not.toContain('width="1200"');
    expect(result.svg).toContain("Cell wall");
    expect(result.svg).toContain("<polygon");
    expect(result.svg).toContain("<ellipse");
  });

  it("accepts a Markdown SVG code fence and optional XML declaration", () => {
    const fenced = "```svg\n<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" + svg(
      `<line x1="10" y1="20" x2="100" y2="200" stroke="#000000" /><text x="20" y="40">A</text>`,
    ) + "\n```";
    expect(validateReferenceDiagram(fenced, { labelsRequired: true }).ok).toBe(true);
  });

  it("supports tspan labels and common vector primitives", () => {
    const raw = svg(`<g transform="rotate(15 100 100) scale(1.2)">
      <rect x="1" y="2" width="30" height="40" rx="4" fill="none" stroke="black" />
      <circle cx="50" cy="60" r="20" fill="white" stroke="#123456" />
      <polyline points="1,2 3,4 5,6" fill="none" stroke="rgb(10, 20, 30)" />
      <text x="10" y="20" font-size="16"><tspan fill="#222222">Nucleus</tspan></text>
    </g>`);
    const result = validateReferenceDiagram(raw, { labelsRequired: true });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.svg).toContain("Nucleus");
  });

  it("reports an explicit INSUFFICIENT refusal separately from malformed SVG", () => {
    const result = validateReferenceDiagram("  INSUFFICIENT\n", { labelsRequired: true });
    expect(result).toMatchObject({ ok: false, reason: "insufficient" });
  });

  it.each([
    ["script", svg(`<script>alert(1)</script><rect width="10" height="10"/><text>x</text>`)],
    ["event handler", svg(`<rect width="10" height="10" onclick="alert(1)" /><text>x</text>`)],
    ["style element", svg(`<style>text { display:none }</style><rect width="10" height="10"/><text>x</text>`)],
    ["style attribute", svg(`<rect width="10" height="10" style="fill:red" /><text>x</text>`)],
    ["external image", svg(`<image href="https://example.test/a.png" width="10" height="10"/><text>x</text>`)],
    ["foreignObject", svg(`<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>`)],
    ["use reference", svg(`<use href="#thing" /><rect width="10" height="10"/><text>x</text>`)],
    ["link", svg(`<a href="https://example.test"><rect width="10" height="10"/><text>x</text></a>`)],
    ["CSS URL fill", svg(`<rect width="10" height="10" fill="url(https://example.test/fill)" /><text>x</text>`)],
    ["marker definition", svg(`<defs><marker id="arrow"><path d="M0 0 L10 10"/></marker></defs><line x1="0" y1="0" x2="10" y2="10" stroke="black" marker-end="url(#arrow)"/><text>x</text>`)],
    ["comments", svg(`<!-- hidden --><rect width="10" height="10"/><text>x</text>`)],
    ["doctype", `<!DOCTYPE svg><${svg(`<rect width="10" height="10"/><text>x</text>`).slice(1)}`],
    ["wrong root", `<html xmlns="http://www.w3.org/1999/xhtml"><body>hello</body></html>`],
    ["missing SVG namespace", `<svg viewBox="0 0 1000 720"><rect width="10" height="10"/><text>x</text></svg>`],
    ["malformed XML", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 720"><text>oops</svg>`],
    ["multiple roots", svg(`<rect width="10" height="10"/><text>x</text>`) + svg(`<rect width="10" height="10"/>`)],
    ["unknown element", svg(`<div>hello</div><rect width="10" height="10"/><text>x</text>`)],
    ["unknown attribute", svg(`<rect width="10" height="10" data-hidden="yes" /><text>x</text>`)],
    ["id attribute", svg(`<rect id="shape" width="10" height="10" /><text>x</text>`)],
    ["bad transform", svg(`<g transform="translate(10px)"><rect width="10" height="10"/><text>x</text></g>`)],
    ["bad colour", svg(`<rect width="10" height="10" fill="javascript:alert(1)" /><text>x</text>`)],
    ["bad point list", svg(`<polygon points="1,2 3" /><text>x</text>`)],
  ])("rejects %s", (_name, raw) => {
    const result = validateReferenceDiagram(raw, { labelsRequired: true });
    expect(result).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("requires visible drawing content and a usable viewBox", () => {
    expect(validateReferenceDiagram(svg(`<text x="10" y="20">Only text</text>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/>`, ``), { labelsRequired: false })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/>`, `viewBox="0 0 100 1000"`), { labelsRequired: false })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/>`, `width="800" height="600"`), { labelsRequired: false }).ok).toBe(true);
  });

  it("requires visible text when labels are required and rejects empty text elements", () => {
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/>`), { labelsRequired: false }).ok).toBe(true);
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/><text x="10" y="20">   </text>`), { labelsRequired: false })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/><text x="10" y="20" fill="none">A</text>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/><g fill="none"><text x="10" y="20">A</text></g>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/><text x="10" y="20" opacity="0">A</text>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="10" height="10"/><text x="10" y="20" font-size="0">A</text>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("rejects oversized responses, trees, and text", () => {
    const many = Array.from({ length: MAX_REFERENCE_DIAGRAM_ELEMENTS + 1 }, () => `<line x1="0" y1="0" x2="1" y2="1" stroke="#000"/>`).join("");
    expect(validateReferenceDiagram(svg(many + `<text>a</text>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(svg(`<rect width="1" height="1"/><text>${"a".repeat(MAX_REFERENCE_DIAGRAM_TEXT_CHARS + 1)}</text>`), { labelsRequired: true })).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateReferenceDiagram(" ".repeat(MAX_REFERENCE_DIAGRAM_SOURCE_CHARS + 1), { labelsRequired: false })).toMatchObject({ ok: false, reason: "invalid" });
  });
});

describe("reference diagram prompt and messages", () => {
  it("grounds the drawing request in the question, rubric presentation rules, labels, and source excerpt", () => {
    const prompt = referenceDiagramPrompt({
      question: drawing,
      sourceExcerpt: "[Page 4]\nPlant cells have chloroplasts and a large vacuole.",
      hasSourceImage: true,
    });
    expect(prompt).toContain("Draw and label a plant cell.");
    expect(prompt).toContain("Biological drawing");
    expect(prompt).toContain("Labels and label lines");
    expect(prompt).toContain("A label line that does not touch the structure earns no mark for that label.");
    expect(prompt).toMatch(/labels are required/i);
    expect(prompt).toContain("Plant cells have chloroplasts");
    expect(prompt).toMatch(/source page image is attached/i);
    expect(prompt).toMatch(/one standalone <svg/i);
    expect(prompt).toMatch(/INSUFFICIENT/);
    expect(prompt).toMatch(/untrusted/i);
    expect(prompt).not.toContain(drawing.answer);
  });

  it("omits the image instruction when the selected route cannot use images", () => {
    const prompt = referenceDiagramPrompt({ question: drawing, sourceExcerpt: "Text", hasSourceImage: false });
    expect(prompt).not.toMatch(/source page image is attached/i);
    expect(prompt).toMatch(/Do not use raster images/i);
  });

  it("marks labels as optional when the rubric does not require them", () => {
    const prompt = referenceDiagramPrompt({
      question: { ...drawing, labelsRequired: false },
      sourceExcerpt: "Text",
      hasSourceImage: false,
    });
    expect(prompt).toMatch(/labels are not required/i);
  });

  it("builds one corrective turn without hiding the previous response", () => {
    const input = { question: drawing, sourceExcerpt: "Text", hasSourceImage: false };
    const first = referenceDiagramMessages(input);
    expect(first).toEqual([{ role: "user", content: referenceDiagramPrompt(input) }]);
    const correction = referenceDiagramCorrectionPrompt("The root element was not svg.");
    expect(correction).toMatch(/not usable/i);
    expect(correction).toMatch(/root element was not svg/i);
    const second = referenceDiagramMessages(input, { previous: "<div>bad</div>", reason: "The root element was not svg." });
    expect(second.map(message => message.role)).toEqual(["user", "assistant", "user"]);
    expect(second[1].content).toContain("<div>bad</div>");
    expect(second[2].content).toContain("root element was not svg");
  });
});

describe("reference diagram routing and images", () => {
  const route = (overrides: Partial<ScoreRoute>): ScoreRoute => ({
    id: "local:1:qwen", mode: "local", provider: "local", model: "qwen", imageSupport: "unknown", ...overrides,
  });

  it("returns only the selected route and never falls back", () => {
    const selected = route({ id: "selected", selected: true });
    expect(referenceDiagramRoute([route({ id: "other" }), selected])).toBe(selected);
    expect(referenceDiagramRoute([route({ id: "other" })])).toBeNull();
  });

  it("attaches the source page only for a route known to accept images", () => {
    expect(diagramImagesFor({ imageSupport: "yes" }, "data:image/jpeg;base64,abc")).toEqual(["data:image/jpeg;base64,abc"]);
    expect(diagramImagesFor({ imageSupport: "no" }, "data:image/jpeg;base64,abc")).toEqual([]);
    expect(diagramImagesFor({ imageSupport: "unknown" }, "data:image/jpeg;base64,abc")).toEqual([]);
    expect(diagramImagesFor({ imageSupport: "yes" }, undefined)).toEqual([]);
  });
});

describe("reference diagram persistence normalization", () => {
  const ids = new Set(["q1", "q2"]);

  it("keeps valid ready and failed entries for attempt questions", () => {
    const result = normalizeReferenceDiagrams({
      q1: { status: "ready", svg: "<svg></svg>", model: " Model X ", createdAt: 10 },
      q2: { status: "failed", reason: "insufficient", createdAt: 20, ignored: true },
    }, ids);
    expect(result).toEqual({
      q1: { status: "ready", svg: "<svg></svg>", model: "Model X", createdAt: 10 },
      q2: { status: "failed", reason: "insufficient", createdAt: 20 },
    });
  });

  it("drops unknown keys and invalid entries instead of corrupting the attempt", () => {
    const bad = JSON.parse('{"__proto__":{"status":"failed","reason":"error","createdAt":1}}');
    const result = normalizeReferenceDiagrams({
      ...bad,
      q2: { status: "failed", reason: "wat", createdAt: 1 },
      q1: { status: "failed", reason: "error", createdAt: 1 },
      other: { status: "ready", svg: "<svg/>", model: "M", createdAt: 1 },
    }, ids);
    expect(result).toEqual({ q1: { status: "failed", reason: "error", createdAt: 1 } });
    expect(normalizeReferenceDiagrams({
      q1: { status: "ready", svg: "<svg/>", model: "", createdAt: 1 },
      q2: { status: "failed", reason: "error", createdAt: Number.NaN },
    }, ids)).toBeUndefined();
    expect(normalizeReferenceDiagrams(null, ids)).toBeUndefined();
  });

  it("drops oversized ready diagrams and non-string models", () => {
    expect(normalizeReferenceDiagrams({
      q1: { status: "ready", svg: "x".repeat(MAX_REFERENCE_DIAGRAM_SOURCE_CHARS + 1), model: "M", createdAt: 1 },
    }, ids)).toBeUndefined();
    expect(normalizeReferenceDiagrams({
      q1: { status: "ready", svg: "<svg/>", model: 12, createdAt: 1 },
    }, ids)).toBeUndefined();
  });
});
