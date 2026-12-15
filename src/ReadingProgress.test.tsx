// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { ReadingProgress } from "./ReadingProgress";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(source: "measured" | "legacy" | null) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(createElement(ReadingProgress, {
    page: 1,
    numPages: 4,
    estimatedMinutes: 12,
    avgMinutesPerPage: 0.7,
    readingWpm: 321,
    targetWpm: 200,
    standardMinutes: 19,
    baseline: false,
    wpmSource: source,
  })));
  const text = container.textContent ?? "";
  act(() => root.unmount());
  container.remove();
  return text;
}

describe("ReadingProgress", () => {
  it("labels a legacy rate as estimated", () => {
    expect(render("legacy")).toContain("Estimated rate ~321 wpm");
  });

  it("shows a measured rate as your rate", () => {
    const text = render("measured");
    expect(text).toContain("Your rate ~321 wpm");
    expect(text).not.toContain("Estimated rate");
  });
});
