const HIGHLIGHT_NAME = "margin-read-word";

export interface WordSpan {
  start: number;
  end: number;
  text: string;
}

type HighlightRegistry = {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
};

const wordCharacter = /[\p{L}\p{N}]/u;

export function wordsWithOffsets(text: string): WordSpan[] {
  const words: WordSpan[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    const start = match.index ?? 0;
    words.push({ start, end: start + match[0].length, text: match[0] });
  }
  return words;
}

/** The word under the spoken character offset, or the next word when speech is between words. */
export function wordAt(text: string, charIndex: number): WordSpan | null {
  const words = wordsWithOffsets(text);
  const at = words.find(word => word.start <= charIndex && charIndex < word.end);
  if (at) return at;
  return words.find(word => word.start >= charIndex) ?? words[words.length - 1] ?? null;
}

/** Finds a whole word, ignoring case and keeping punctuation. */
export function findWordIndex(text: string, word: string, from = 0): number {
  const needle = word.trim();
  if (!needle) return -1;
  const haystack = text.toLowerCase();
  const lower = needle.toLowerCase();
  let index = Math.max(0, from);
  while (index <= haystack.length - lower.length) {
    index = haystack.indexOf(lower, index);
    if (index < 0) return -1;
    const before = text[index - 1];
    const after = text[index + lower.length];
    if ((!before || !wordCharacter.test(before)) && (!after || !wordCharacter.test(after))) return index;
    index += Math.max(1, lower.length);
  }
  return -1;
}

interface TextNodeStart {
  node: Text;
  start: number;
}

interface LayerIndex {
  text: string;
  nodes: TextNodeStart[];
  words: Map<string, number[]>;
}

function wordKey(value: string): string {
  return value.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/** Offsets of each word in one pass, so repeating words never trigger another full-page search. */
export function indexWords(text: string): Map<string, number[]> {
  const words = new Map<string, number[]>();
  for (const word of wordsWithOffsets(text)) {
    const key = wordKey(word.text);
    if (!key) continue;
    const offsets = words.get(key);
    if (offsets) offsets.push(word.start);
    else words.set(key, [word.start]);
  }
  return words;
}

export function wordStartIn(words: Map<string, number[]>, word: string, from = 0): number {
  const offsets = words.get(wordKey(word));
  if (!offsets?.length) return -1;
  return offsets.find(offset => offset >= from) ?? offsets[0];
}

function indexLayer(layer: Element): LayerIndex {
  const nodes: TextNodeStart[] = [];
  let text = "";
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const current = node as Text;
    nodes.push({ node: current, start: text.length });
    text += current.data;
  }
  return { text, nodes, words: indexWords(text) };
}

const layerIndexes = new WeakMap<Element, LayerIndex | null>();
const observedLayers = new WeakSet<Element>();

function cachedLayer(layer: Element): LayerIndex {
  if (layerIndexes.has(layer)) {
    const cached = layerIndexes.get(layer);
    if (cached) return cached;
  } else if (typeof MutationObserver !== "undefined" && !observedLayers.has(layer)) {
    observedLayers.add(layer);
    const observer = new MutationObserver(() => layerIndexes.set(layer, null));
    observer.observe(layer, { childList: true, characterData: true, subtree: true });
  }
  const index = indexLayer(layer);
  layerIndexes.set(layer, index);
  return index;
}

function locate(nodes: TextNodeStart[], offset: number) {
  let low = 0;
  let high = nodes.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (nodes[middle].start <= offset) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  const entry = nodes[found];
  return { node: entry.node, offset: Math.max(0, Math.min(offset - entry.start, entry.node.data.length)) };
}

function registry(): HighlightRegistry | undefined {
  return (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
}

let request = 0;
let currentPage = 0;
let currentLayer: Element | null = null;
let cursor = 0;

function show(page: number, word: string, token: number, attempt: number) {
  if (token !== request || typeof document === "undefined") return;
  const layer = document.querySelector(`.page[data-page-number="${page}"] .textLayer`);
  if (!layer) {
    if (attempt < 14 && typeof window !== "undefined") window.setTimeout(() => show(page, word, token, attempt + 1), 70);
    return;
  }
  if (page !== currentPage || layer !== currentLayer) {
    currentPage = page;
    currentLayer = layer;
    cursor = 0;
  }
  const index = cachedLayer(layer);
  let start = wordStartIn(index.words, word, cursor);
  if (start < 0) start = wordStartIn(index.words, word, 0);
  if (start < 0) start = findWordIndex(index.text, word, 0);
  if (start < 0) {
    if (attempt < 3 && typeof window !== "undefined") window.setTimeout(() => show(page, word, token, attempt + 1), 70);
    return;
  }
  cursor = start + word.trim().length;
  const registryNow = registry();
  const HighlightConstructor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  if (!registryNow || !HighlightConstructor) return;
  const end = Math.min(start + word.trim().length, index.text.length);
  const from = locate(index.nodes, start);
  const to = locate(index.nodes, end);
  if (!from.node.data.length || !to.node.data.length) return;
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  registryNow.set(HIGHLIGHT_NAME, new HighlightConstructor(range));
}

/** Paints the spoken word in the rendered PDF text layer, retrying while the page renders. */
export function highlightReadingWord(page: number, word: string) {
  const text = word.trim();
  if (!text) return;
  const token = ++request;
  show(page, text, token, 0);
}

export function clearReadingHighlight() {
  request += 1;
  currentPage = 0;
  currentLayer = null;
  cursor = 0;
  registry()?.delete(HIGHLIGHT_NAME);
}
