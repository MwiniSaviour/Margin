import { describe, expect, it } from "vitest";
import {
  countWords,
  DEFAULT_TARGET_WPM,
  normalizeTargetWpm,
  pageWordCounts,
  readingStats,
  targetMinutes,
  wordsRemaining,
} from "./readingTarget";
import type { StudyActivity } from "./study";

const activity = (over: Partial<StudyActivity>): StudyActivity => ({
  id: "a", kind: "reading", docId: "doc", at: 1_000_000, durationMs: 60_000, pages: 1, ...over,
});

describe("reading target", () => {
  it("counts words and splits them by page", () => {
    expect(countWords("Hello, world! It's a test—one, two.")).toBe(7);
    const text = "[Page 1]\nOne two three\n\n[Page 2]\nFour five\n\n[Page 3]\nSix\n\n";
    expect(pageWordCounts(text, 3)).toEqual([3, 2, 1]);
    expect(pageWordCounts("Just one page of text", 1)).toEqual([5]);
  });

  it("uses remaining words, including the current page, for the standard time", () => {
    const pages = [100, 200, 300];
    expect(wordsRemaining(pages, 1)).toBe(600);
    expect(wordsRemaining(pages, 2)).toBe(500);
    expect(targetMinutes(600, 200)).toBe(3);
    expect(targetMinutes(0, 200)).toBeNull();
    expect(DEFAULT_TARGET_WPM).toBe(200);
    expect(normalizeTargetWpm("250")).toBe(250);
    expect(normalizeTargetWpm(5)).toBe(50);
    expect(normalizeTargetWpm("bad")).toBe(200);
  });

  it("measures speed from actual words and reading time, not document averages", () => {
    const pages = [10, 1_000, 500];
    const stats = readingStats([
      activity({ durationMs: 120_000, pages: 2, wordsRead: 300, readingMs: 120_000 }),
    ], "doc", pages, 1_000_000);

    expect(stats).toMatchObject({
      readingWpm: 150,
      wpmSource: "measured",
      wpmSessions: 1,
    });
  });

  it("falls back to a best-effort estimate for legacy sessions", () => {
    const stats = readingStats([
      activity({ durationMs: 60_000, pages: 1 }),
    ], "doc", [100, 200, 0], 1_000_000);

    expect(stats).toMatchObject({
      readingWpm: 150,
      wpmSource: "legacy",
      wpmSessions: 1,
    });
  });

  it("uses precise sessions instead of legacy estimates once available", () => {
    const stats = readingStats([
      activity({ id: "old", durationMs: 60_000, pages: 1 }),
      activity({ id: "new", at: 900_000, durationMs: 60_000, pages: 1, wordsRead: 120, readingMs: 60_000 }),
    ], "doc", [1_000], 1_000_000);

    expect(stats).toMatchObject({ readingWpm: 120, wpmSource: "measured", wpmSessions: 1 });
  });

  it("does not treat image-only precise sessions as legacy page counts", () => {
    const stats = readingStats([
      activity({ durationMs: 60_000, pages: 2, wordsRead: 0, readingMs: 0 }),
    ], "doc", [100, 200], 1_000_000);

    expect(stats.readingWpm).toBeNull();
    expect(stats.wpmSource).toBeNull();
  });

  it("ignores sessions that are too short to measure", () => {
    expect(readingStats([
      activity({ durationMs: 20_000, wordsRead: 40, readingMs: 20_000 }),
    ], "doc", [1_000], 1_000_000).readingWpm).toBeNull();

    expect(readingStats([activity({ docId: "other" })], "doc", [1_000], 1_000_000).readingWpm).toBeNull();
  });

  it("keeps extreme measurements inside a believable range", () => {
    expect(readingStats([
      activity({ durationMs: 60_000, wordsRead: 100_000, readingMs: 60_000 }),
    ], "doc", [1_000], 1_000_000).readingWpm).toBe(1_000);
  });
});
