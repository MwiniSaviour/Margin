import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const root = path.resolve(import.meta.dirname, "..");
const icon = await readFile(path.join(root, "public", "icon-192.png"));
const pdf = await PDFDocument.create();
const iconImage = await pdf.embedPng(icon);
const regular = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

const ink = rgb(0.07, 0.08, 0.1);
const muted = rgb(0.39, 0.42, 0.46);
const line = rgb(0.86, 0.87, 0.89);
const accent = rgb(0.08, 0.09, 0.11);

const sections = [
  {
    title: "Getting around",
    body: [
      "Margin is a focused reader for PDFs, Word documents, presentations, and course files.",
      "Scroll to read continuously, or use the page box at the bottom of the window to jump to a page.",
      "The sidebar on the left shows page thumbnails. Switch to Outline to see this document's bookmarks, one for each section.",
      "Zoom with Ctrl + + and Ctrl + -. On a Mac, use Command wherever this guide says Ctrl.",
    ],
  },
  {
    title: "Finding text",
    body: [
      "Press Ctrl + F to search the document. Every match is highlighted, and the results list shows the matching pages.",
      "Bookmark pages you want to return to. Bookmarked pages stay in the sidebar and can be filtered.",
      "Highlights, notes, and reading positions are saved on this device, so they are ready when you reopen the document.",
    ],
  },
  {
    title: "Organizing pages",
    body: [
      "Open Organize pages to rotate, remove, or add pages. Changes are made to a copy, so the original file stays untouched.",
      "Drag pages to reorder them, or select several pages and move them together.",
      "Export the result as a new PDF when you are finished.",
    ],
  },
  {
    title: "Study tools",
    body: [
      "Ask AI can explain a passage, summarize a course document, or make a quiz and flashcards.",
      "Select text to highlight it, add a note, or ask about that passage.",
      "Read aloud follows the document while it speaks. The reading progress bar estimates how much time is left.",
      "Your files, notes, and conversations stay on this device unless you connect a cloud provider.",
    ],
  },
];

const width = 595.28;
const height = 841.89;
const margin = 56;

for (const [index, section] of sections.entries()) {
  const page = pdf.addPage([width, height]);
  page.drawImage(iconImage, { x: margin, y: height - margin - 34, width: 34, height: 34 });
  page.drawText("Margin", { x: margin + 46, y: height - margin - 26, size: 18, font: bold, color: ink });
  page.drawText("A calm place to read and study", { x: margin + 46, y: height - margin - 11, size: 9, font: regular, color: muted });
  page.drawLine({ start: { x: margin, y: height - margin - 50 }, end: { x: width - margin, y: height - margin - 50 }, thickness: 1, color: line });
  page.drawText(String(index + 1).padStart(2, "0"), { x: width - margin - 20, y: height - margin - 26, size: 10, font: bold, color: muted });

  let y = height - margin - 100;
  page.drawText(section.title, { x: margin, y, size: 26, font: bold, color: ink });
  y -= 32;
  page.drawRectangle({ x: margin, y: y + 12, width: 46, height: 3, color: accent });
  y -= 28;

  for (const paragraph of section.body) {
    const words = paragraph.split(" ");
    let current = "";
    const lines = [];
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (regular.widthOfTextAtSize(candidate, 11.5) > width - margin * 2) {
        lines.push(current);
        current = word;
      } else current = candidate;
    }
    if (current) lines.push(current);
    for (const text of lines) {
      page.drawText(text, { x: margin, y, size: 11.5, font: regular, color: ink, lineHeight: 16 });
      y -= 16;
    }
    y -= 12;
  }

  page.drawText("Margin sample", { x: margin, y: margin - 18, size: 9, font: regular, color: muted });
  page.drawText(`${index + 1} / ${sections.length}`, { x: width - margin - 24, y: margin - 18, size: 9, font: regular, color: muted });
}

const bytes = await pdf.save();
await writeFile(path.join(root, "public", "sample.pdf"), bytes);
await mkdir(path.join(root, "android", "app", "src", "main", "assets", "public"), { recursive: true });
await writeFile(path.join(root, "android", "app", "src", "main", "assets", "public", "sample.pdf"), bytes);
console.log(`sample.pdf: ${bytes.length} bytes`);
