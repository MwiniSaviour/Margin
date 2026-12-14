import type { StudyActivity } from "./study";
import {
  measuredReadingWpm,
  readingWpmFrom,
  type WpmSource,
} from "./readingMetrics";

export const DEFAULT_TARGET_WPM = 200;
const RATE_WINDOW_MS = 30 * 86_400_000;

export interface ReadingStats {
  minutes: number;
  pages: number;
  readingWpm: number | null;
  wpmSource: WpmSource | null;
  wpmSessions: number;
  avgMinutesPerPage: number | null;
  avgTextWordsPerPage: number | null;
}

export function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu) ?? []).length;
}

/** Word count for each 1-based page, taken from documentText's `[Page n]` blocks. */
export function pageWordCounts(text: string, pageCount: number): number[] {
  const counts = Array.from({ length: Math.max(0, pageCount) }, () => 0);
  const blocks = [...text.matchAll(/\[Page\s+(\d+)\]\s*([\s\S]*?)(?=\n\[Page\s+\d+\]|\s*$)/g)];
  for (const block of blocks) {
    const page = Number(block[1]);
    if (page >= 1 && page <= counts.length) counts[page - 1] = countWords(block[2]);
  }
  if (!blocks.length && counts.length === 1) counts[0] = countWords(text);
  return counts;
}

/** Words on the current page and later; the open page is not finished yet. */
export function wordsRemaining(pageWords: number[], currentPage: number): number {
  return pageWords.slice(Math.max(0, currentPage - 1)).reduce((sum, words) => sum + words, 0);
}

export function targetMinutes(words: number, wpm: number): number | null {
  if (words <= 0 || !Number.isFinite(wpm) || wpm <= 0) return null;
  return Math.max(1, Math.ceil(words / wpm));
}

export function normalizeTargetWpm(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return DEFAULT_TARGET_WPM;
  return Math.min(1000, Math.max(50, Math.round(number)));
}

function textPageAverage(pageWords: number[]): number | null {
  const readable = pageWords.filter(words => words > 0);
  if (!readable.length) return null;
  return readable.reduce((sum, words) => sum + words, 0) / readable.length;
}

/**
 * Prefer measured words-per-minute from precise sessions. Legacy sessions only
 * provide a best-effort estimate until enough precise sessions replace them.
 */
export function readingStats(
  activities: StudyActivity[],
  docId: string,
  pageWords: number[],
  now = Date.now(),
): ReadingStats {
  const relevant = activities.filter(activity => activity.docId === docId && activity.kind === "reading" &&
    activity.durationMs > 0 && activity.at <= now && activity.at >= now - RATE_WINDOW_MS);
  const minutes = relevant.reduce((sum, activity) => sum + activity.durationMs, 0) / 60_000;
  const pages = relevant.reduce((sum, activity) => sum + (activity.pages ?? 0), 0);
  const avgTextWordsPerPage = textPageAverage(pageWords);

  let measured = measuredReadingWpm(relevant);
  if (measured.readingWpm === null) {
    const legacy = relevant.filter(activity => activity.readingMs === undefined && activity.wordsRead === undefined &&
      (activity.pages ?? 0) > 0 && activity.durationMs > 0);
    if (avgTextWordsPerPage !== null && legacy.length) {
      const words = legacy.reduce((sum, activity) => sum + (activity.pages ?? 0) * avgTextWordsPerPage, 0);
      const readingMs = legacy.reduce((sum, activity) => sum + activity.durationMs, 0);
      measured = readingWpmFrom(words, readingMs, "legacy", legacy.length);
    }
  }

  return {
    minutes,
    pages,
    ...measured,
    avgTextWordsPerPage,
    avgMinutesPerPage: measured.readingWpm !== null && avgTextWordsPerPage !== null
      ? avgTextWordsPerPage / measured.readingWpm
      : null,
  };
}
