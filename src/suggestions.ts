import { detectStudyIntent, practicePromptsFor } from "./studyIntent";

const STOPWORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "about", "when", "where", "which", "would", "could", "should", "have", "has", "are", "was", "were", "its", "their", "press", "margin", "document", "page", "text", "try", "use", "read", "make"]);

function topics(text: string): string[] {
  const lines = text.split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !/^\[Page \d+\]$/.test(line) && line.length <= 60 && !/[.!?]$/.test(line));
  const headings = lines.filter(line => /^[A-Z]/.test(line) && line.split(/\s+/).length <= 8);
  const words = (text.toLowerCase().match(/\b[a-z][a-z'-]{4,}\b/g) ?? [])
    .filter(word => !STOPWORDS.has(word));
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  const frequent = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([word]) => word);
  const found = [...new Set(headings)];
  for (const word of frequent) {
    if (found.length >= 3) break;
    if (!found.some(heading => heading.toLowerCase().includes(word))) found.push(word);
  }
  return found.slice(0, 3);
}

/**
 * Without a query the original prompts are returned. With one, an intent replaces the chips;
 * an ordinary question keeps them and adds the practice prompts as defaults.
 */
export function suggestionsFor(text: string, context: { page: number; text: string } | null, query?: string): string[] {
  const base = context
    ? ["Explain this passage in plain words", "Define the key term in this passage", "Give an example from this passage"]
    : topics(text).slice(0, 3).map((topic, index) => `${["Explain", "Define", "Give an example of"][index] ?? "Explain"} "${topic}"`);
  if (query === undefined) return base;
  const intent = detectStudyIntent(query);
  if (intent) return practicePromptsFor(intent);
  return [...base, ...practicePromptsFor(null)];
}
