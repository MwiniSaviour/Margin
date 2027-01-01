import { useId } from "react";
import { Icon } from "./icons";
import { achievementFor, type AchievementBand } from "./testAchievement";
import type { TestAttempt } from "./study";
import "./test-achievement.css";

export {
  ACHIEVEMENT_BANDS,
  achievementBand,
  achievementFor,
  scorePercent,
  type AchievementMetric,
  type AchievementTier,
  type TestAchievement,
} from "./testAchievement";
export type { AchievementBand } from "./testAchievement";

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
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
  const gradientId = `ach-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const pending = attempt.marking?.pending ?? [];
  if (pending.length > 0) {
    return (
      <section
        className={`test-achievement test-achievement-pending${className ? ` ${className}` : ""}`}
        aria-label="Test submitted, marking in progress"
      >
        <div className="test-achievement-surface ach-pending-surface">
          <div className="ach-pending-main">
            <span className="ach-pending-kicker">Test submitted</span>
            <h3>Marking in progress</h3>
            <p className="ach-pending-summary">
              {formatNumber(attempt.correct)} of {formatNumber(attempt.total)} marks assessed
              <span aria-hidden="true"> · </span>
              {pending.length} still marking
            </p>
          </div>
          {onReview && (
            <button type="button" className="ach-review" onClick={onReview}>
              Review answers <Icon name="chevronRight" size={13} />
            </button>
          )}
        </div>
      </section>
    );
  }
  const achievement = achievementFor(attempt);
  const { band, metrics } = achievement;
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
