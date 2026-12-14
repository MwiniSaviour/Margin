export interface NormalizedRegion {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A selected part of a rendered page image, ready to send to the assistant. */
export interface ImageSelection {
  /** The cropped region as a PNG data URL. */
  dataUrl: string;
  mime: "image/png";
  pageNumber: number;
  region: NormalizedRegion;
}

export interface DisplayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

import { visionPromptNote } from "./visionSuggestion";

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Turns two points on the displayed image into an ordered, normalized rectangle. */
export function normalizeRegion(
  start: { x: number; y: number },
  end: { x: number; y: number },
): NormalizedRegion {
  return {
    left: clamp01(Math.min(start.x, end.x)),
    top: clamp01(Math.min(start.y, end.y)),
    right: clamp01(Math.max(start.x, end.x)),
    bottom: clamp01(Math.max(start.y, end.y)),
  };
}

/** A selection smaller than this is a click, not an area worth asking about. */
export function isUsableRegion(region: NormalizedRegion, min = 0.01) {
  return region.right - region.left >= min && region.bottom - region.top >= min;
}

/** Where the normalized selection sits inside a displayed canvas. */
export function displayRectFor(region: NormalizedRegion, box: DisplayRect): DisplayRect {
  return {
    left: box.left + region.left * box.width,
    top: box.top + region.top * box.height,
    width: (region.right - region.left) * box.width,
    height: (region.bottom - region.top) * box.height,
  };
}

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/** Converts a normalized selection into whole-pixel source coordinates on the rendered canvas. */
export function cropRectForRegion(region: NormalizedRegion, width: number, height: number): CropRect {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const left = clamp01(Math.min(region.left, region.right));
  const top = clamp01(Math.min(region.top, region.bottom));
  const right = clamp01(Math.max(region.left, region.right));
  const bottom = clamp01(Math.max(region.top, region.bottom));
  const sx = Math.min(w - 1, Math.floor(left * w));
  const sy = Math.min(h - 1, Math.floor(top * h));
  const ex = Math.max(sx + 1, Math.min(w, Math.ceil(right * w)));
  const ey = Math.max(sy + 1, Math.min(h, Math.ceil(bottom * h)));
  return { sx, sy, sw: ex - sx, sh: ey - sy };
}

/** Crops the selected region out of the viewer's already-rendered canvas. */
export function cropCanvasToDataUrl(source: HTMLCanvasElement, region: NormalizedRegion): string {
  const { sx, sy, sw, sh } = cropRectForRegion(region, source.width, source.height);
  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;
  const context = out.getContext("2d");
  if (!context) {
    out.width = out.height = 0;
    throw new Error("The selected area couldn't be cropped.");
  }
  context.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
  const url = out.toDataURL("image/png");
  out.width = out.height = 0;
  return url;
}

interface PageBlock { page: number; text: string }

function pageBlocks(text: string): PageBlock[] {
  const matches = [...text.matchAll(/\[Page (\d+)\]\n/g)];
  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? (matches[index + 1].index ?? text.length) : text.length;
    return { page: Number(match[1]), text: text.slice(start, end).trim() };
  });
}

/** The text of one page from documentText's `[Page N]` format. */
export function pageTextFromDocument(text: string, pageNumber: number): string {
  return pageBlocks(text).find(block => block.page === pageNumber)?.text ?? "";
}

const MAX_SURROUNDING_CHARS = 1200;
const excerpt = (text: string) => text.length > MAX_SURROUNDING_CHARS
  ? `${text.slice(0, MAX_SURROUNDING_CHARS).trimEnd()}…`
  : text;

/**
 * Nearest readable page before and after the selected one, as short `[Page N]` excerpts.
 * Together with the selected page that is at most three pages of context.
 */
export function surroundingPageText(text: string, pageNumber: number, maxPages = 2): string {
  const blocks = pageBlocks(text);
  const index = blocks.findIndex(block => block.page === pageNumber);
  if (index < 0 || maxPages < 1) return "";
  const neighbors: PageBlock[] = [];
  for (let i = index - 1; i >= 0; i--) {
    if (blocks[i].text) { neighbors.push(blocks[i]); break; }
  }
  for (let i = index + 1; i < blocks.length; i++) {
    if (blocks[i].text) { neighbors.push(blocks[i]); break; }
  }
  return neighbors.slice(0, maxPages)
    .map(block => `[Page ${block.page}]\n${excerpt(block.text)}`)
    .join("\n\n");
}

export interface ImageContextInput {
  pageNumber: number;
  region: NormalizedRegion;
  pageText?: string;
  /** Short `[Page N]` excerpts of the readable pages beside the selected one. */
  surroundingText?: string;
  /** What a local vision model saw, when one was available. */
  description?: string | null;
  /** The crop itself is attached to the question, so no description is needed. */
  imageAttached?: boolean;
}

const TEXT_PASSAGE_CHARS = 8_000;

export interface TextPassageContextInput {
  pageNumber: number;
  text: string;
  pageText?: string;
  surroundingText?: string;
}

/** The document text sent with a text question: the selection, its page, and nearby pages. */
export function buildTextPassageDocumentText({ pageNumber, text, pageText, surroundingText }: TextPassageContextInput): string {
  let remaining = TEXT_PASSAGE_CHARS;
  const section = (label: string, body: string) => {
    if (remaining <= 0) return "";
    const clipped = body.trim().slice(0, Math.max(0, remaining - label.length - 2));
    const value = `${label}\n${clipped || "(No readable text.)"}`;
    remaining -= value.length + 2;
    return value;
  };
  const sections = [
    section(`[Selected text - page ${pageNumber}]`, text || "(No selected text.)"),
    section(`[Page ${pageNumber} - selected page text]`, pageText || "(No extractable text on this page.)"),
  ];
  if (surroundingText?.trim()) sections.push(section("[Surrounding page text]", surroundingText));
  return sections.filter(Boolean).join("\n\n").slice(0, TEXT_PASSAGE_CHARS);
}

/** The document text sent with an image question: the crop's location, its interpretation and nearby pages. */
export function buildImageDocumentText({ pageNumber, region, pageText, surroundingText, description, imageAttached }: ImageContextInput): string {
  const area = [
    `left ${region.left.toFixed(3)}`,
    `top ${region.top.toFixed(3)}`,
    `right ${region.right.toFixed(3)}`,
    `bottom ${region.bottom.toFixed(3)}`,
  ].join(", ");
  const image = imageAttached
    ? "[What the selected image region shows]\nThe cropped image is attached to the question. It shows only the selected region, not the whole page; describe that region from the image."
    : description?.trim()
      ? `[What the selected image region shows]\n${description.trim()}`
      : visionPromptNote();
  const page = pageText?.trim() || "(No extractable text on this page.)";
  const sections = [
    `[Selected image region — page ${pageNumber}]`,
    `Area: ${area} (each value is a fraction of the page image).`,
    image,
    `[Page ${pageNumber} — selected page text]\n${page}`,
  ];
  if (surroundingText?.trim()) sections.push(`[Surrounding page text]\n${surroundingText.trim()}`);
  return sections.join("\n\n");
}
