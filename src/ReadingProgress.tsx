import type { WpmSource } from "./readingMetrics";

interface Props {
  page: number;
  numPages: number;
  estimatedMinutes: number | null;
  avgMinutesPerPage: number | null;
  readingWpm: number | null;
  targetWpm: number;
  standardMinutes: number | null;
  baseline: boolean;
  wpmSource: WpmSource | null;
}

export function ReadingProgress({ page, numPages, estimatedMinutes, avgMinutesPerPage, readingWpm, targetWpm, standardMinutes, baseline, wpmSource }: Props) {
  const pending = baseline ? "Using the target rate until a precise reading session is recorded." : undefined;
  const estimated = wpmSource === "legacy" ? "Estimated from older page-count sessions until a precise session is recorded." : undefined;
  const mins = (value: number | null) => value === null ? "—" : String(Math.round(value));
  return (
    <div className="reading-progress" role="group" aria-label="Document reading progress">
      <span className="reading-progress-estimate" data-progress="estimate" title={pending ?? estimated}>
        <span className="estimate-long">Est. {estimatedMinutes === 0 ? "0" : mins(estimatedMinutes)} min left</span>
        <span className="estimate-short">Est. {estimatedMinutes === 0 ? "0" : mins(estimatedMinutes)} min</span>
      </span>
      <span className="reading-progress-divider" aria-hidden="true" data-progress-divider="average" />
      <span className="reading-progress-average" data-progress="average" title={pending ?? estimated}>
        Avg. {avgMinutesPerPage === null ? "—" : avgMinutesPerPage.toFixed(1)} min/page
      </span>
      <span className="reading-progress-divider" aria-hidden="true" data-progress-divider="rate" />
      <span className="reading-progress-rate" data-progress="rate"
        title={readingWpm === null ? "Start reading to measure your rate." : estimated}>
        {wpmSource === "legacy" ? "Estimated rate" : "Your rate"} {readingWpm === null ? "—" : `~${readingWpm} wpm`}
      </span>
      <span className="reading-progress-divider" aria-hidden="true" data-progress-divider="target" />
      <span className="reading-progress-target" data-progress="target">Target {targetWpm} wpm</span>
      <span className="reading-progress-divider" aria-hidden="true" data-progress-divider="standard" />
      <span className="reading-progress-standard" data-progress="standard">Standard {mins(standardMinutes)} min left</span>
      <span className="reading-progress-help" data-progress="help">
        <button type="button" aria-label="How these reading estimates work" title="How these reading estimates work">?</button>
        <span className="reading-progress-help-popover" role="tooltip">
          <strong>How these numbers work</strong>
          <span><b>Est. min left</b> — remaining words divided by your measured reading speed.</span>
          <span><b>Avg. min/page</b> — average minutes per text page at that speed.</span>
          <span><b>Your rate</b> — words per minute measured from actual words and focused reading time.</span>
          <span><b>Target</b> — your words-per-minute goal, set in Settings → Reading (200 by default).</span>
          <span><b>Standard min left</b> — remaining words divided by the target rate: the time a reader at your goal needs.</span>
          <span>Est. and Avg. use the target rate until a precise reading session is recorded.</span>
          <span>Word counts come from the document's text; image-only pages are excluded from speed.</span>
        </span>
      </span>
    </div>
  );
}
