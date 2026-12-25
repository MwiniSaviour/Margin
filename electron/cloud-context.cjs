const { selectPassages } = require("./local-runtime.cjs");

const CLOUD_PASSAGE_CHARS = 60_000;
const HIGHLIGHT_CHARS = 12_000;

/**
 * Cloud models get the selected passage when one exists, or the most relevant
 * pages from a long document. A whole document is never rejected just because
 * Margin capped its extracted text.
 */
function cloudDocument(document, messages, maxChars = CLOUD_PASSAGE_CHARS) {
  const passage = messages.at(-1)?.context;
  const selected = String(passage?.text ?? "");
  const original = String(document.text ?? "");
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : CLOUD_PASSAGE_CHARS;
  if (document.contextPack) return document;
  if (passage && selected.trim()) {
    const block = `[Page ${passage.page}]\n${selected.slice(0, HIGHLIGHT_CHARS)}`;
    const room = Math.max(0, limit - block.length - 2);
    const kept = original.slice(0, room);
    return { ...document, text: `${block}\n\n${kept}`, truncated: document.truncated || kept.length < original.length };
  }
  const question = String(messages.at(-1)?.content ?? "");
  const passages = selectPassages(original, question, limit);
  if (!passages.length) {
    if (original.length <= limit) return document;
    return { ...document, text: original.slice(0, limit), truncated: true };
  }
  return {
    ...document,
    text: passages.map(item => `[Page ${item.page}]\n${item.text}`).join("\n\n"),
    truncated: true,
  };
}

module.exports = { cloudDocument, CLOUD_PASSAGE_CHARS, HIGHLIGHT_CHARS };
