// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LearningHealthCard, type LearningHealthCardProps } from "./LearningHealthCard";
import type { AchievementSummary, LearningRecommendation } from "./learningHealth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const summary = (overrides: Partial<AchievementSummary> = {}): AchievementSummary => ({
  total: 4,
  counts: { platinum: 2, gold: 1, silver: 1, bronze: 0, steel: 0, slate: 0 },
  tiers: [
    { tier: "platinum", label: "Platinum", count: 2 },
    { tier: "gold", label: "Gold", count: 1 },
    { tier: "silver", label: "Silver", count: 1 },
  ],
  ...overrides,
});

const recommendations: LearningRecommendation[] = [
  { id: "doc:os:reread", text: "Reread OS for 20 min before your next retake." },
  { id: "review:due", text: "Clear 2 due reviews before your next reading session." },
  { id: "doc:net:steady", text: "Read 15 min of Networks before the next test." },
];

const originalMatchMedia = window.matchMedia;
let root: Root;
let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: originalMatchMedia });
});

const mount = async (props: Partial<LearningHealthCardProps> = {}) => {
  await act(async () => {
    root.render(createElement(LearningHealthCard, {
      achievements: summary(),
      recommendations,
      dueCards: 0,
      ...props,
    }));
  });
};

describe("LearningHealthCard", () => {
  it("renders the achievement ring, earned tiers, and the current next step", async () => {
    await mount();
    expect(container.querySelector(".health-title")?.textContent).toBe("Learning health");
    expect(container.querySelector(".health-sub")?.textContent).toBe("Tests and reading, at a glance");
    expect(container.querySelector(".health-ring-value")?.textContent).toBe("4");
    expect(container.querySelector(".health-ring-label")?.textContent).toBe("Achievements");
    expect(container.querySelectorAll(".health-ring-segment")).toHaveLength(3);

    const rows = [...container.querySelectorAll(".health-legend-row")];
    expect(rows.map(row => row.querySelector(".health-legend-name")?.textContent)).toEqual(["Platinum", "Gold", "Silver"]);
    expect(rows.map(row => row.querySelector(".health-legend-count")?.textContent)).toEqual(["2", "1", "1"]);

    expect(container.querySelector(".health-advice-label")?.textContent).toBe("Next");
    expect(container.querySelector(".health-advice-text")?.textContent).toBe(recommendations[0].text);
    expect(container.querySelectorAll(".health-pips i")).toHaveLength(3);
    expect([...container.querySelectorAll(".health-pips i")].map(dot => dot.classList.contains("active")))
      .toEqual([true, false, false]);
    expect(container.querySelectorAll(".health-kebab i")).toHaveLength(3);
    expect(container.querySelector("[aria-live]")).toBeNull();
  });

  it("shows a quiet empty state without earned tiers or suggestions", async () => {
    await mount({
      achievements: summary({
        total: 0,
        tiers: [],
        counts: { platinum: 0, gold: 0, silver: 0, bronze: 0, steel: 0, slate: 0 },
      }),
      recommendations: [],
    });
    expect(container.querySelector(".health-ring-value")?.textContent).toBe("0");
    expect(container.querySelector(".health-ring-label")?.textContent).toBe("Achievements");
    expect(container.querySelectorAll(".health-ring-segment")).toHaveLength(0);
    expect(container.querySelector(".health-legend-empty")?.textContent).toBe("Complete a test to earn a tier.");
    expect(container.querySelector(".health-advice")).toBeNull();
    expect(container.querySelector(".health-action")).toBeNull();
  });

  it("keeps the due-review treatment and review action only when material can be opened", async () => {
    const onOpenReview = vi.fn();
    await mount({ dueCards: 2, onOpenReview });
    expect(container.querySelector(".library-learning-health")?.classList.contains("needs-review")).toBe(true);
    const action = container.querySelector(".health-action") as HTMLButtonElement | null;
    expect(action?.textContent).toContain("Open material to review");
    await act(async () => { action?.click(); });
    expect(onOpenReview).toHaveBeenCalledTimes(1);

    await mount({ dueCards: 2, onOpenReview: undefined });
    expect(container.querySelector(".library-learning-health")?.classList.contains("needs-review")).toBe(true);
    expect(container.querySelector(".health-action")).toBeNull();
  });

  it("rotates the next step every 30 seconds without immediate repeats", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    await mount();
    expect(container.querySelector(".health-advice-text")?.textContent).toBe(recommendations[0].text);

    await act(async () => { vi.advanceTimersByTime(29_999); });
    expect(container.querySelector(".health-advice-text")?.textContent).toBe(recommendations[0].text);

    await act(async () => { vi.advanceTimersByTime(1); });
    expect(container.querySelector(".health-advice-text")?.textContent).toBe(recommendations[1].text);
    expect([...container.querySelectorAll(".health-pips i")].map(dot => dot.classList.contains("active")))
      .toEqual([false, true, false]);

    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(container.querySelector(".health-advice-text")?.textContent).toBe(recommendations[0].text);
    expect([...container.querySelectorAll(".health-pips i")].map(dot => dot.classList.contains("active")))
      .toEqual([true, false, false]);
  });

  it("does not auto-rotate when reduced motion is requested", async () => {
    vi.useFakeTimers();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        matches: true,
        media: "(prefers-reduced-motion: reduce)",
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    await mount();
    await act(async () => { vi.advanceTimersByTime(90_000); });
    expect(container.querySelector(".health-advice-text")?.textContent).toBe(recommendations[0].text);
    expect(container.querySelector(".health-pips i.active")).toBe(container.querySelector(".health-pips i"));
  });
});
