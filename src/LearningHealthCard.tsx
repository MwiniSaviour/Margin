import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import {
  nextRecommendationIndex,
  RECOMMENDATION_ROTATION_MS,
  type AchievementSummary,
  type LearningRecommendation,
} from "./learningHealth";
import "./learning-health.css";

const RING_RADIUS = 62;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_GAP = Math.min(27, RING_CIRCUMFERENCE * 0.07);

export interface LearningHealthCardProps {
  achievements: AchievementSummary;
  recommendations: readonly LearningRecommendation[];
  dueCards?: number;
  onOpenReview?: () => void;
}

interface RingSegment {
  tier: string;
  length: number;
  offset: number;
}

function ringSegments(achievements: AchievementSummary): RingSegment[] {
  if (!achievements.tiers.length || achievements.total <= 0) return [];
  if (achievements.tiers.length === 1) {
    return [{ tier: achievements.tiers[0].tier, length: RING_CIRCUMFERENCE, offset: 0 }];
  }
  const available = Math.max(1, RING_CIRCUMFERENCE - RING_GAP * achievements.tiers.length);
  let cursor = 0;
  return achievements.tiers.map(entry => {
    const length = Math.max(0.01, available * (entry.count / achievements.total));
    const segment = { tier: entry.tier, length, offset: cursor };
    cursor += length + RING_GAP;
    return segment;
  });
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function LearningHealthCard({
  achievements,
  recommendations,
  dueCards = 0,
  onOpenReview,
}: LearningHealthCardProps) {
  const [activeId, setActiveId] = useState<string | null>(() => recommendations[0]?.id ?? null);
  const recommendationsRef = useRef(recommendations);
  recommendationsRef.current = recommendations;
  const recommendationKey = recommendations.map(item => item.id).join("\u001f");
  const activeIndex = Math.max(0, recommendations.findIndex(item => item.id === activeId));
  const active = recommendations[activeIndex] ?? null;
  const segments = ringSegments(achievements);
  const needsReview = dueCards > 0;

  useEffect(() => {
    setActiveId(current => {
      const items = recommendationsRef.current;
      if (current && items.some(item => item.id === current)) return current;
      return items[0]?.id ?? null;
    });
  }, [recommendationKey]);

  useEffect(() => {
    if (recommendations.length < 2 || reducedMotion()) return;
    const timer = window.setInterval(() => {
      const items = recommendationsRef.current;
      if (items.length < 2) return;
      setActiveId(current => {
        const index = items.findIndex(item => item.id === current);
        const next = nextRecommendationIndex(items.length, index);
        return items[next]?.id ?? current;
      });
    }, RECOMMENDATION_ROTATION_MS);
    return () => window.clearInterval(timer);
  }, [recommendationKey, recommendations.length]);

  return (
    <aside
      className={`library-learning-health${needsReview ? " needs-review" : ""}`}
      aria-label="Learning health"
    >
      <div className="health-head">
        <div>
          <h3 className="health-title">Learning health</h3>
          <div className="health-sub">Tests and reading, at a glance</div>
        </div>
        <span className="health-kebab" aria-hidden="true"><i /><i /><i /></span>
      </div>

      <div className="health-body">
        <div className="health-ring-wrap">
          <svg
            className="health-ring"
            viewBox="0 0 160 160"
            role="img"
            aria-label={`${achievements.total} ${achievements.total === 1 ? "achievement" : "achievements"}`}
          >
            <circle className="health-ring-track" cx="80" cy="80" r={RING_RADIUS} />
            <g transform="rotate(-90 80 80)">
              {segments.map(segment => (
                <circle
                  key={segment.tier}
                  className={`health-ring-segment health-tier-${segment.tier}`}
                  cx="80"
                  cy="80"
                  r={RING_RADIUS}
                  strokeDasharray={`${segment.length} ${Math.max(0, RING_CIRCUMFERENCE - segment.length)}`}
                  strokeDashoffset={-segment.offset}
                />
              ))}
            </g>
          </svg>
          <div className="health-ring-center" aria-hidden="true">
            <strong className="health-ring-value">{achievements.total}</strong>
            <span className="health-ring-label">{achievements.total === 1 ? "Achievement" : "Achievements"}</span>
          </div>
        </div>

        <div className="health-legend">
          {achievements.tiers.length ? (
            <div className="health-legend-list">
              {achievements.tiers.map(entry => (
                <div className="health-legend-row" key={entry.tier}>
                  <span className={`health-legend-dot health-tier-${entry.tier}`} aria-hidden="true" />
                  <span className="health-legend-name">{entry.label}</span>
                  <span className="health-legend-count">{entry.count}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="health-legend-empty">Complete a test to earn a tier.</p>
          )}

          {active && (
            <div className="health-advice">
              <div className="health-advice-meta">
                <span className="health-advice-label">Next</span>
                {recommendations.length > 1 && (
                  <span className="health-pips" aria-hidden="true">
                    {recommendations.map((item, index) => (
                      <i key={item.id} className={index === activeIndex ? "active" : undefined} />
                    ))}
                  </span>
                )}
              </div>
              <p className="health-advice-text" key={active.id}>{active.text}</p>
            </div>
          )}

          {needsReview && onOpenReview && (
            <button type="button" className="health-action" onClick={onOpenReview}>
              Open material to review <Icon name="chevronRight" size={13} />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
