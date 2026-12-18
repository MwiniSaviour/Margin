import type { DocumentStudy, StudyActivity, StudyCourse } from "./study";
import { achievementFor, latestSeriesAttempts } from "./testAchievement";

export type { AchievementSummary, AchievementTier, AchievementTierSummary } from "./testAchievement";

const DAY = 86_400_000;
const TEST_WINDOW_MS = 30 * DAY;
const READING_WINDOW_MS = 7 * DAY;

export const MAX_RECOMMENDATIONS = 3;
export const RECOMMENDATION_ROTATION_MS = 30_000;

export interface LearningRecommendation {
  id: string;
  text: string;
}

export interface LearningHealthInput {
  courses: readonly StudyCourse[];
  studies: ReadonlyMap<string, DocumentStudy>;
  activities: readonly StudyActivity[];
  dueCards?: number;
  now?: number;
}

interface DocumentMetrics {
  id: string;
  name: string;
  readMinutes: number;
  attempts: number;
  correct: number;
  total: number;
  accuracy: number | null;
}

interface CourseMetrics {
  id: string;
  name: string;
  readMinutes: number;
  attempts: number;
  correct: number;
  total: number;
  accuracy: number | null;
  docs: DocumentMetrics[];
}

interface Candidate extends LearningRecommendation {
  priority: number;
}

function cleanName(raw: string, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const compact = raw.replace(/\.(pdf|docx?|pptx?|txt|md)$/i, "").replace(/\s+/g, " ").trim();
  if (!compact) return fallback;
  return compact.length > 30 ? `${compact.slice(0, 29).trimEnd()}…` : compact;
}

export function formatStudyDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0 min";
  if (minutes < 59.5) return `${Math.max(1, Math.round(minutes))} min`;
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const remainder = rounded % 60;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

export function learningRecommendations(input: LearningHealthInput): LearningRecommendation[] {
  const now = typeof input.now === "number" && Number.isFinite(input.now) ? input.now : Date.now();
  const readingWindowStart = now - READING_WINDOW_MS;
  const attemptWindowStart = now - TEST_WINDOW_MS;
  const docsById = new Map<string, DocumentMetrics>();
  const courses: CourseMetrics[] = [];

  for (const course of input.courses) {
    if (!course || typeof course.id !== "string" || !course.id) continue;
    const documents = Array.isArray(course.documents) ? course.documents : [];
    const attached: DocumentMetrics[] = [];
    for (const document of documents) {
      if (!document || typeof document.id !== "string" || !document.id || docsById.has(document.id)) continue;
      const metrics: DocumentMetrics = {
        id: document.id,
        name: cleanName(document.name, "this material"),
        readMinutes: 0,
        attempts: 0,
        correct: 0,
        total: 0,
        accuracy: null,
      };
      const study = input.studies.get(document.id);
      if (study && Array.isArray(study.quizHistory)) {
        for (const attempt of latestSeriesAttempts(study.quizHistory)) {
          const completedAt = attempt.completedAt;
          if (!Number.isFinite(completedAt) || completedAt < attemptWindowStart || completedAt > now) continue;
          const result = achievementFor(attempt);
          if (!Number.isFinite(result.total) || result.total <= 0) continue;
          const correct = Number.isFinite(result.correct)
            ? Math.max(0, Math.min(result.correct, result.total)) : 0;
          metrics.attempts += 1;
          metrics.correct += correct;
          metrics.total += result.total;
        }
      }
      if (metrics.total > 0) metrics.accuracy = Math.round((metrics.correct / metrics.total) * 100);
      docsById.set(document.id, metrics);
      attached.push(metrics);
    }
    const readMinutes = attached.reduce((sum, document) => sum + document.readMinutes, 0);
    const attempts = attached.reduce((sum, document) => sum + document.attempts, 0);
    const correct = attached.reduce((sum, document) => sum + document.correct, 0);
    const total = attached.reduce((sum, document) => sum + document.total, 0);
    courses.push({
      id: course.id,
      name: cleanName(course.name, "this course"),
      readMinutes,
      attempts,
      correct,
      total,
      accuracy: total > 0 ? Math.round((correct / total) * 100) : null,
      docs: attached,
    });
  }

  for (const activity of input.activities) {
    if (!activity || activity.kind !== "reading") continue;
    const at = activity.at;
    if (!Number.isFinite(at) || at < readingWindowStart || at > now) continue;
    if (!docsById.has(activity.docId)) continue;
    const minutes = Number.isFinite(activity.durationMs) && activity.durationMs > 0
      ? activity.durationMs / 60_000 : 0;
    if (minutes <= 0) continue;
    const document = docsById.get(activity.docId)!;
    document.readMinutes += minutes;
  }

  for (const course of courses) {
    let readMinutes = 0;
    let attempts = 0;
    let correct = 0;
    let total = 0;
    for (const document of course.docs) {
      readMinutes += document.readMinutes;
      attempts += document.attempts;
      correct += document.correct;
      total += document.total;
    }
    course.readMinutes = readMinutes;
    course.attempts = attempts;
    course.correct = correct;
    course.total = total;
    course.accuracy = total > 0 ? Math.round((correct / total) * 100) : null;
  }

  const allDocs = [...docsById.values()];
  const overallAttempts = allDocs.reduce((sum, document) => sum + document.attempts, 0);
  const overallCorrect = allDocs.reduce((sum, document) => sum + document.correct, 0);
  const overallTotal = allDocs.reduce((sum, document) => sum + document.total, 0);
  const overallAccuracy = overallTotal > 0 ? Math.round((overallCorrect / overallTotal) * 100) : null;
  const totalReading = allDocs.reduce((sum, document) => sum + document.readMinutes, 0);
  const dueCards = typeof input.dueCards === "number" && Number.isFinite(input.dueCards)
    ? Math.max(0, Math.floor(input.dueCards)) : 0;

  const candidates = new Map<string, Candidate>();
  const add = (id: string, priority: number, text: string) => {
    if (!id || candidates.has(id)) return;
    candidates.set(id, { id, priority, text });
  };

  if (dueCards > 0) {
    add("review:due", 96 + Math.min(3, dueCards / 5),
      `Clear ${dueCards} due ${dueCards === 1 ? "review" : "reviews"} before your next reading session.`);
  }

  for (const document of allDocs) {
    const name = document.name;
    const read = document.readMinutes;
    if (document.attempts > 0 && document.accuracy !== null) {
      const accuracy = document.accuracy;
      if (accuracy < 70) {
        if (read < 20) {
          add(`doc:${document.id}:reread`, 88 + (70 - accuracy) * 0.15 + (document.attempts >= 2 ? 2 : 0),
            `Reread ${name} for 20 min before your next retake.`);
        } else {
          add(`doc:${document.id}:recall`, 82 + (70 - accuracy) * 0.12,
            `You've read ${name} for ${formatStudyDuration(read)}. Try a quick recall test.`);
        }
      } else if (accuracy >= 85) {
        if (read < 15) {
          add(`doc:${document.id}:maintain`, 46 + (accuracy - 85) * 0.3,
            `You're scoring ${accuracy}% in ${name}. A 15-min read keeps it sharp.`);
        } else if (document.attempts >= 2) {
          add(`doc:${document.id}:stretch`, 40 + (accuracy - 85) * 0.3,
            `You're scoring ${accuracy}% in ${name}. Try a timed paper to stretch.`);
        }
      } else if (read < 15) {
        add(`doc:${document.id}:steady`, 64 + (84 - accuracy) * 0.15,
          `You're averaging ${accuracy}% in ${name}. Read 15 min before the next test.`);
      } else if (read >= 90) {
        add(`doc:${document.id}:quiz`, 52,
          `You've read ${name} for ${formatStudyDuration(read)}. Try a timed quiz.`);
      } else if (document.attempts >= 2) {
        add(`doc:${document.id}:steady-review`, 50,
          `You're averaging ${accuracy}% in ${name}. A 20-min review can lift it.`);
      }
    } else if (read >= 1) {
      add(`doc:${document.id}:baseline`, 60 + Math.min(8, read * 0.08),
        `You've read ${name} for ${formatStudyDuration(read)}. Take a short test.`);
    }
  }

  for (const course of courses) {
    const name = course.name;
    const read = course.readMinutes;
    if (course.attempts > 0 && course.accuracy !== null) {
      const accuracy = course.accuracy;
      if (accuracy < 70) {
        if (read < 30) {
          add(`course:${course.id}:focus`, 85 + (70 - accuracy) * 0.1,
            `Set aside 25 min for ${name} before its next test.`);
        } else {
          add(`course:${course.id}:recall`, 79 + (70 - accuracy) * 0.1,
            `You've spent ${formatStudyDuration(read)} in ${name}. Try quick recall before the next test.`);
        }
      } else if (course.docs.length >= 2 && accuracy >= 85 && read >= 60 && course.attempts >= 2) {
        add(`course:${course.id}:stretch`, 44 + (accuracy - 85) * 0.2,
          `You've put ${formatStudyDuration(read)} into ${name}. Try a timed paper.`);
      } else if (course.docs.length >= 2 && accuracy >= 70 && accuracy < 85 && read < 20) {
        add(`course:${course.id}:steady`, 56,
          `A short read across ${name} can lift your ${accuracy}% average.`);
      }
    } else if (course.attempts === 0 && read >= 1 && course.docs.length >= 2) {
      add(`course:${course.id}:baseline`, 62 + Math.min(5, read * 0.04),
        `You've read ${formatStudyDuration(read)} across ${name}. Take a short test.`);
    }
  }

  const coursesWithDocs = courses.filter(course => course.docs.length > 0);
  if (coursesWithDocs.length >= 2) {
    const most = [...coursesWithDocs].sort((a, b) => b.readMinutes - a.readMinutes || a.id.localeCompare(b.id))[0];
    const least = [...coursesWithDocs].sort((a, b) => a.readMinutes - b.readMinutes || a.id.localeCompare(b.id))[0];
    if (most.id !== least.id && most.readMinutes >= 30 && most.readMinutes - least.readMinutes >= 25) {
      add(`reading:courses:${most.id}:${least.id}`,
        70 + Math.min(8, (most.readMinutes - least.readMinutes) / 30),
        `You've read ${most.name} for ${formatStudyDuration(most.readMinutes)}. Give ${least.name} 20 min next.`);
    }
  }

  for (const course of courses) {
    if (course.docs.length < 2) continue;
    const most = [...course.docs].sort((a, b) => b.readMinutes - a.readMinutes || a.id.localeCompare(b.id))[0];
    const least = [...course.docs].sort((a, b) => a.readMinutes - b.readMinutes || a.id.localeCompare(b.id))[0];
    if (most.id !== least.id && most.readMinutes >= 25 && least.readMinutes < 10 &&
      most.readMinutes - least.readMinutes >= 20) {
      add(`reading:docs:${course.id}:${least.id}`,
        66 + Math.min(6, (most.readMinutes - least.readMinutes) / 30),
        `You've read ${most.name} for ${formatStudyDuration(most.readMinutes)}. Give ${least.name} 15 min next.`);
    }
  }

  if (overallAttempts > 0 && overallAccuracy !== null) {
    if (overallAccuracy < 70) {
      add("study:rebound", 38 + (70 - overallAccuracy) * 0.15,
        `Your recent accuracy is ${overallAccuracy}%. Review missed answers before the next test.`);
    } else if (overallAccuracy >= 85) {
      add("study:stretch", 36 + (overallAccuracy - 85) * 0.3,
        `You're averaging ${overallAccuracy}% across recent tests. Try a timed paper.`);
    } else {
      add("study:steady", 34,
        `You're averaging ${overallAccuracy}% across recent tests. Take one timed quiz.`);
    }
  }
  if (overallAttempts > 0 && totalReading < 1) {
    add("study:add-reading", 55, "Add one 20-min reading session before your next test.");
  } else if (overallAttempts === 0 && totalReading >= 1) {
    add("study:turn-reading", 58, "Take a short test to turn reading into achievements.");
  }

  return [...candidates.values()]
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
    .slice(0, MAX_RECOMMENDATIONS)
    .map(({ id, text }) => ({ id, text }));
}

export function nextRecommendationIndex(count: number, currentIndex: number, random: () => number = Math.random): number {
  if (!Number.isFinite(count) || count <= 1) return 0;
  const total = Math.floor(count);
  const current = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < total ? currentIndex : -1;
  const sample = random();
  const value = Math.max(0, Math.min(0.999999999, Number.isFinite(sample) ? sample : 0));
  if (current === -1) return Math.floor(value * total);
  const draw = Math.min(total - 2, Math.floor(value * (total - 1)));
  return draw >= current ? draw + 1 : draw;
}
