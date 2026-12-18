import { useId } from "react";
import { Icon, type IconName } from "./icons";
import { resolvedMcqCorrectIndex, type ExamQuestion, type TestMode } from "./examSchema";
import type { StudyQuestion, TestAnswerValue, TestAttempt } from "./study";
import "./test-achievement.css";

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

const SCALLOPS = Array.from({ length: 18 }, (_, index) => {
  const angle = (index / 18) * Math.PI * 2;
  return {
    cx: 80 + Math.cos(angle) * 43,
    cy: 72 + Math.sin(angle) * 43,
  };
});

function Rosette({ band, gradientId }: { band: AchievementBand; gradientId: string }) {
  const rim = `url(#${gradientId}-rim)`;
  const face = `url(#${gradientId}-face)`;
  const ribbon = `url(#${gradientId}-ribbon)`;
  return (
    <svg className="ach-rosette" viewBox="0 0 160 190" role="img" aria-label={`${band.label} rosette, grade ${band.grade}`}>
      <defs>
        <linearGradient id={`${gradientId}-rim`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" className="ach-stop-deep" />
          <stop offset="0.18" className="ach-stop-light" />
          <stop offset="0.42" className="ach-stop-mid" />
          <stop offset="0.62" className="ach-stop-light" />
          <stop offset="0.82" className="ach-stop-bg" />
          <stop offset="1" className="ach-stop-deep" />
        </linearGradient>
        <radialGradient id={`${gradientId}-face`} cx="0.32" cy="0.24" r="0.9">
          <stop offset="0" className="ach-stop-light" />
          <stop offset="0.3" className="ach-stop-bg" />
          <stop offset="0.7" className="ach-stop-mid" />
          <stop offset="1" className="ach-stop-deep" />
        </radialGradient>
        <linearGradient id={`${gradientId}-ribbon`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" className="ach-stop-mid" />
          <stop offset="0.3" className="ach-stop-light" />
          <stop offset="0.62" className="ach-stop-bg" />
          <stop offset="1" className="ach-stop-deep" />
        </linearGradient>
      </defs>
      <g className="ach-ribbon" aria-hidden="true">
        <path d="M59 103 C53 120 49 137 47 156 L65 146 L74 165 L84 108 Z" fill={ribbon} />
        <path d="M101 103 C107 120 111 137 113 156 L95 146 L86 165 L76 108 Z" fill={ribbon} />
        <path d="M62 111 C58 124 55 136 53 149" className="ach-ribbon-shine" />
        <path d="M98 111 C102 124 105 136 107 149" className="ach-ribbon-shine" />
      </g>
      <g className="ach-seal" aria-hidden="true">
        {SCALLOPS.map((scallop, index) => (
          <circle key={index} cx={scallop.cx} cy={scallop.cy} r="11" fill={rim} className="ach-scallop" />
        ))}
        <circle cx="80" cy="72" r="49" fill={rim} className="ach-rim" />
        <circle cx="80" cy="72" r="42" fill={face} className="ach-face" />
        <circle cx="80" cy="72" r="36" className="ach-face-rule" />
        <path d="M49 58 A38 38 0 0 1 105 45" className="ach-gloss" />
        <path d="M46 84 A39 39 0 0 0 104 101" className="ach-lower-gloss" />
        <g className="ach-sparkles">
          <path d="M36 25 C38 33 39 34 47 36 C39 38 38 39 36 47 C34 39 33 38 25 36 C33 34 34 33 36 25 Z" />
          <path d="M123 18 C124.5 23 125 23.5 130 25 C125 26.5 124.5 27 123 32 C121.5 27 121 26.5 116 25 C121 23.5 121.5 23 123 18 Z" />
          <path d="M138 72 C139 76 139.5 76.5 143 78 C139.5 79.5 139 80 138 84 C137 80 136.5 79.5 133 78 C136.5 76.5 137 76 138 72 Z" />
        </g>
        <text x="80" y="86" textAnchor="middle" className="ach-grade-shadow">{band.grade}</text>
        <text x="80" y="84" textAnchor="middle" className="ach-grade">{band.grade}</text>
      </g>
    </svg>
  );
}

interface Props {
  attempt: TestAttempt;
  onReview?: () => void;
  className?: string;
}

export function TestAchievementCard({ attempt, onReview, className }: Props) {
  const achievement = achievementFor(attempt);
  const { band, metrics } = achievement;
  const gradientId = `ach-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const marks = `${formatNumber(achievement.correct)}/${formatNumber(achievement.total)}`;
  return (
    <section
      className={`test-achievement${className ? ` ${className}` : ""}`}
      data-tier={band.tier}
      aria-label={`${band.label} achievement, grade ${band.grade}, ${band.classification}, ${marks} correct`}
    >
      <div className="test-achievement-surface">
        <div className="ach-left">
          <p className="ach-congrats"><span aria-hidden="true">✦</span> Congratulations! <span aria-hidden="true">✦</span></p>
          <Rosette band={band} gradientId={gradientId} />
          <p className="ach-motivation">{band.motivation}</p>
        </div>
        <div className="ach-divider" aria-hidden="true" />
        <div className="ach-right">
          <div className="ach-head">
            <div className="ach-head-main">
              <span className="ach-mini-seal" aria-hidden="true"><Icon name="sparkle" size={15} /></span>
              <div>
                <span className="ach-kicker">{achievement.kindLabel}</span>
                <h3 className="ach-classification">{band.classification}</h3>
              </div>
            </div>
            <div className="ach-marks" aria-label={`${marks} correct`}>
              <strong>{marks}</strong>
              <span>correct</span>
            </div>
          </div>
          <div className="ach-metrics">
            {metrics.map(metric => {
              const width = Math.max(0, Math.min(100, metric.percent));
              return (
                <div className={`ach-metric${metric.id === "total" ? " ach-metric-total" : ""}`} key={metric.id}>
                  <span className="ach-metric-label"><Icon name={metric.icon} size={12} /> {metric.label}</span>
                  <div className="ach-bar" role="presentation">
                    <i style={{ transform: `scaleX(${width / 100})` }} />
                  </div>
                  <span className="ach-metric-value">{metric.value}</span>
                </div>
              );
            })}
          </div>
          {onReview && (
            <button type="button" className="ach-review" onClick={onReview}>
              Review answers <Icon name="chevronRight" size={13} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
