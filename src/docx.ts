import { extractRawText } from "mammoth/mammoth.browser.js";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export interface Presentation {
  data: Uint8Array;
  notes: { page: number; text: string }[];
}

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 50;
const FONT_SIZE = 11;
const LEADING = FONT_SIZE + 4;

export async function convertDocx(blob: Blob, signal: AbortSignal): Promise<Presentation> {
  const source = new Uint8Array(await blob.arrayBuffer());
  const copy = new Uint8Array(source.length);
  copy.set(source);
  const arrayBuffer = copy.buffer;
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  const { value } = await extractRawText({ arrayBuffer });
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");

  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const maxChars = Math.floor((PAGE_WIDTH - MARGIN * 2) / (FONT_SIZE * 0.5));
  let page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  const paragraphs = value.split(/\r?\n/);
  for (const paragraph of paragraphs) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const text = paragraph.replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim();
    if (!text) { y -= LEADING / 2; continue; }
    const lines = text.match(new RegExp(`.{1,${maxChars}}`, "g")) ?? [text];
    for (const line of lines) {
      if (y < MARGIN) {
        page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
        y = PAGE_HEIGHT - MARGIN;
      }
      page.drawText(line, { x: MARGIN, y, size: FONT_SIZE, font, color: rgb(0.1, 0.1, 0.1) });
      y -= LEADING;
    }
    y -= 3;
  }

  return { data: await pdf.save(), notes: [] };
}
