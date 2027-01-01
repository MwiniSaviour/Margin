import type { IconName } from "./icons";
import { resolvedMcqCorrectIndex, type ExamQuestion, type TestMode } from "./examSchema";
import type { DocumentStudy, StudyQuestion, TestAnswerValue, TestAttempt } from "./study";

export type AchievementTier = "platinum" | "gold" | "silver" | "bronze" | "steel" | "slate";

export interface AchievementBand {
  min: number;
  tier: AchievementTier;
  label: string;
  grade: string;
  classification: string;
  motivation: string;
}

export const ACHIEVEMENT_BANDS: readonly AchievementBand[] = [
  { min: 95, tier: "platinum", label: "Platinum", grade: "A+", classification: "Distinction", motivation: "Outstanding command of every section. Keep this standard." },
  { min: 90, tier: "gold", label: "Gold", grade: "A+", classification: "Distinction", motivation: "A brilliant result. One more push and Platinum is yours." },
  { min: 80, tier: "silver", label: "Silver", grade: "A", classification: "Distinction", motivation: "Strong, confident work. Sharpen the few gaps to climb higher." },
  { min: 70, tier: "bronze", label: "Bronze", grade: "B", classification: "Merit", motivation: "Solid progress. Revisit the lower bars and strengthen them." },
  { min: 60, tier: "steel", label: "Steel", grade: "C", classification: "Pass", motivation: "You made it through. Review the misses and aim for Merit." },
  { min: 0, tier: "slate", label: "Slate", grade: "F", classification: "Needs work", motivation: "This attempt is a starting point. Review each answer and retake." },
];

export const ACHIEVEMENT_TIER_ORDER: readonly AchievementTier[] = ACHIEVEMENT_BANDS.map(band => band.tier);

const TIER_LABELS = Object.fromEntries(ACHIEVEMENT_BANDS.map(band => [band.tier, band.label])) as Record<AchievementTier, string>;

export function scorePercent(correct: number, total: number): number {
  if (!Number.isFinite(correct) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((correct / total) * 100)));
}

export function achievementBand(percent: number): AchievementBand {
  const value = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  return ACHIEVEMENT_BANDS.find(band => value >= band.min) ?? ACHIEVEMENT_BANDS[ACHIEVEMENT_BANDS.length - 1];
}

export interface AchievementMetric {
  id: string;
  label: string;
  icon: IconName;
  correct: number;
  total: number;
  percent: number;
  value: string;
}

export interface TestAchievement {
  band: AchievementBand;
  percent: number;
  correct: number;
  total: number;
  kindLabel: string;
  metrics: AchievementMetric[];
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function hasKind(question: StudyQuestion | ExamQuestion): question is ExamQuestion {
  return "kind" in question;
}

function normalized(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.;,!?:'"()]+$/g, "");
}

function objectiveCorrect(question: StudyQuestion | ExamQuestion, answer: TestAnswerValue): boolean {
  if (!hasKind(question)) return typeof answer === "number" && answer === question.answer;
  if (question.kind === "mcq") return typeof answer === "number" && answer === resolvedMcqCorrectIndex(question);
  if (question.kind === "truefalse") return typeof answer === "boolean" && answer === question.correctBoolean;
  if (question.kind === "objective") return typeof answer === "string" && normalized(answer) === normalized(question.answer ?? "");
  return false;
}

function derivedSectionScores(attempt: TestAttempt): Record<string, { correct: number; total: number }> {
  const scores: Record<string, { correct: number; total: number }> = {};
  attempt.questions.forEach((question, index) => {
    const section = hasKind(question) ? question.section : "objective";
    const marks = hasKind(question) ? question.marks : 1;
    const entry = scores[section] ?? { correct: 0, total: 0 };
    entry.total += marks;
    const result = attempt.scoreResults.find(item => item.questionId === question.id);
    if (result) entry.correct += result.total;
    else if (objectiveCorrect(question, attempt.answers[index] ?? null)) entry.correct += marks;
    scores[section] = entry;
  });
  return scores;
}

const SECTION_ROWS: readonly { section: string; label: string; icon: IconName }[] = [
  { section: "objective", label: "Objective", icon: "check" },
  { section: "theory", label: "Theory", icon: "note" },
  { section: "practical", label: "Practical", icon: "pen" },
];

export function achievementFor(attempt: TestAttempt): TestAchievement {
  const derived = derivedSectionScores(attempt);
  const derivedTotal = Object.values(derived).reduce((sum, entry) => sum + entry.total, 0);
  const derivedCorrect = Object.values(derived).reduce((sum, entry) => sum + entry.correct, 0);
  const total = attempt.total > 0 ? attempt.total : derivedTotal;
  const correct = attempt.total > 0 ? attempt.correct : Math.min(derivedCorrect, total);
  const percent = scorePercent(correct, total);
  const band = achievementBand(percent);
  const metrics: AchievementMetric[] = [{
    id: "total",
    label: "Total Score",
    icon: "gauge",
    correct,
    total,
    percent,
    value: `${percent}%`,
  }];
  for (const row of SECTION_ROWS) {
    const stored = attempt.sectionScores[row.section];
    const entry = stored && stored.total > 0 ? stored : derived[row.section];
    if (!entry || entry.total <= 0) continue;
    const sectionPercent = scorePercent(entry.correct, entry.total);
    metrics.push({
      id: row.section,
      label: row.label,
      icon: row.icon,
      correct: entry.correct,
      total: entry.total,
      percent: sectionPercent,
      value: `${formatNumber(entry.correct)}/${formatNumber(entry.total)}`,
    });
  }
  return {
    band,
    percent,
    correct,
    total,
    kindLabel: (attempt.mode as TestMode) === "exam" ? "Exam accomplishment" : "Quiz accomplishment",
    metrics,
  };
}

/** Groups a retake of the same test together so only its latest result counts. */
export function attemptSeriesKey(attempt: Pick<TestAttempt, "id" | "paperId" | "mode" | "examType" | "questions">): string {
  const paperId = typeof attempt.paperId === "string" ? attempt.paperId.trim() : "";
  if (paperId) return `paper:${paperId}`;
  const questions = Array.isArray(attempt.questions) ? attempt.questions : [];
  const ids = questions
    .map(question => question && typeof question.id === "string" ? question.id : "")
    .filter(Boolean);
  if (ids.length) {
    const mode = attempt.mode || "quiz";
    const examType = attempt.examType || "basic";
    return `questions:${mode}:${examType}:${JSON.stringify([...ids].sort())}`;
  }
  return `attempt:${typeof attempt.id === "string" && attempt.id ? attempt.id : "unknown"}`;
}

/** Latest result per test series (paper or legacy question set), regardless of age. */
export function latestSeriesAttempts(history: readonly TestAttempt[]): TestAttempt[] {
  const latest = new Map<string, { attempt: TestAttempt; completedAt: number }>();
  for (const attempt of history) {
    if (!attempt || typeof attempt !== "object" || attempt.marking) continue;
    const key = attemptSeriesKey(attempt);
    const completedAt = Number.isFinite(attempt.completedAt) ? attempt.completedAt : 0;
    const existing = latest.get(key);
    if (!existing || completedAt > existing.completedAt) latest.set(key, { attempt, completedAt });
  }
  return [...latest.values()].map(entry => entry.attempt);
}

export interface AchievementTierSummary {
  tier: AchievementTier;
  label: string;
  count: number;
}

export interface AchievementSummary {
  total: number;
  tiers: AchievementTierSummary[];
  counts: Record<AchievementTier, number>;
}

export function summarizeAchievements(studies: ReadonlyMap<string, DocumentStudy>): AchievementSummary {
  const counts: Record<AchievementTier, number> = {
    platinum: 0, gold: 0, silver: 0, bronze: 0, steel: 0, slate: 0,
  };
  let total = 0;
  for (const study of studies.values()) {
    if (!study || !Array.isArray(study.quizHistory)) continue;
    for (const attempt of latestSeriesAttempts(study.quizHistory)) {
      const result = achievementFor(attempt);
      if (!Number.isFinite(result.total) || result.total <= 0) continue;
      counts[result.band.tier] += 1;
      total += 1;
    }
  }
  const tiers = ACHIEVEMENT_TIER_ORDER
    .filter(tier => counts[tier] > 0)
    .map(tier => ({ tier, label: TIER_LABELS[tier], count: counts[tier] }));
  return { total, tiers, counts };
}
