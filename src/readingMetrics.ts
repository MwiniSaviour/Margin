import type { StudyActivity } from "./study";

export const MIN_READING_MS = 60_000;
export const MIN_READING_WORDS = 100;
export const MIN_READING_WPM = 50;
export const MAX_READING_WPM = 1_000;

export type WpmSource = "measured" | "legacy";

export interface ReadingWpm {
  readingWpm: number | null;
  wpmSource: WpmSource | null;
  wpmSessions: number;
}

export function clampReadingWpm(value: number): number {
  return Math.min(MAX_READING_WPM, Math.max(MIN_READING_WPM, Math.round(value)));
}

export function isPreciseReading(activity: StudyActivity): boolean {
  return activity.kind === "reading" &&
    Number.isFinite(activity.wordsRead) && (activity.wordsRead ?? 0) > 0 &&
    Number.isFinite(activity.readingMs) && (activity.readingMs ?? 0) > 0;
}

export function readingWpmFrom(
  words: number,
  readingMs: number,
  source: WpmSource,
  sessions: number,
): ReadingWpm {
  if (readingMs < MIN_READING_MS || words < MIN_READING_WORDS) {
    return { readingWpm: null, wpmSource: null, wpmSessions: 0 };
  }
  return {
    readingWpm: clampReadingWpm(words / readingMs * 60_000),
    wpmSource: source,
    wpmSessions: sessions,
  };
}

/** Aggregate precise reading sessions only; legacy sessions cannot supply WPM. */
export function measuredReadingWpm(activities: StudyActivity[]): ReadingWpm {
  const precise = activities.filter(isPreciseReading);
  const words = precise.reduce((sum, activity) => sum + (activity.wordsRead ?? 0), 0);
  const readingMs = precise.reduce((sum, activity) => sum + (activity.readingMs ?? 0), 0);
  return readingWpmFrom(words, readingMs, "measured", precise.length);
}
