# Incremental Exam Scoring and Honest Progress Design

Date: 2026-12-31

## Problem

Written and drawing answers are marked only after Finish, one request at a time, and
those score requests reuse the paper-generation request machinery. Starting a score
sets the shared progress to 95%, while the normal score success and provider-failure
paths leave it there. The UI then shows a generating percentage and an inert Cancel
control after no generation is running.

The same finish path also turns a failed or unavailable model score into a zero-mark
`ScoreResult`. A model failure is therefore indistinguishable from a genuine zero,
counts against the learner, and is presented as "needs review" rather than as a failed
mark.

Finally, paper marks and rubric marks are independent. The model supplies
`question.marks`, while the marking prompt and `ScoreResult.max` use the rubric total
(10 for a short theory answer, 50 for a COEM essay, 20 for a drawing). Attempt totals
and section totals use `question.marks`; question cards show the rubric maximum. New
papers and previously saved papers can therefore show a result such as `2 of 17`
alongside a score out of 50.

## Goals

- Start marking an answered written/drawing question when the learner advances, without
  delaying the next question.
- Wait for every required mark before showing a final mark. A failure produces an
  explicit failure/retry state, never a zero or a partial final result.
- Keep scoring and paper-generation requests, progress, and cancellation separate.
- Use one set of marks everywhere: question marks, rubric maximum, earned marks,
  section totals, attempt total, and review cards.
- Preserve unfinished answers, completed attempts, activity records, and the existing
  paper-generation fallback behaviour.
- Distinguish a failed mark from a valid zero mark and from a low-confidence mark that
  still carries a score.

## Out of Scope

- Changing rubric criteria, marking instructions, grade bands, or model selection.
- Re-marking or rewriting completed attempts already in history.
- Marking while an answer is being typed; scoring uses an immutable snapshot taken when
  the learner leaves or finishes the question.
- A manual score editor, a "finish anyway" or "mark as zero" action, or a review queue
  for low-confidence scores.
- Persisting a half-finished scoring pass so it resumes after leaving the Test tab.
- Changing generation progress, the offline paper-generation fallback, or explicit
  paper-generation cancellation.

## Mark Scale

Every question has one canonical mark value:

| Question kind | Rubric | Marks |
| --- | --- | --- |
| `mcq`, `truefalse`, `objective` | none (marked locally) | 1 |
| `theory` | `theory-short` | 10 |
| `essay` | `coem` | 50 |
| `drawing` | its drawing rubric | 20 |

- A shared helper derives marks from the question kind and resolved rubric. The parser
  uses it for every question before deriving `totalMarks` and checking the blueprint.
  A mark value or paper total supplied by the model never determines the maximum.
  Partial paper parsing uses the same rule.
- The marking prompt, `ScoreResult.max`, and a question's marks all come from that
  helper. A valid mark can be any value from zero to that maximum.
- Test totals, section totals, the finish result, and review cards use the same
  canonical values. There is no second maximum taken from the stored question.
- Saved papers are not edited. When an older saved paper or active test has marks that
  differ from the canonical values, the test run normalizes its in-memory questions and
  totals once, so a new attempt made from it is consistent. Its answers, index, and
  timer are preserved. Existing completed attempts keep their recorded totals and
  scores.

## Separate Generation and Scoring Requests

Paper generation keeps its existing request path, progress value, and Cancel control.
That progress is tied to the specific paper-generation request and is cleared on that
request's success, failure, or cancellation.

Scoring gets its own request path:

- Each score request has its own id and request-local event handling. It never reads or
  writes the generation progress, cancellation state, paper-generation request, or
  shared chat-busy state. A paper can still be generating while answers are being
  marked, and either request can settle without disturbing the other.
- The scorer returns an explicit outcome: a validated `ScoreResult`, or a failure with
  a short message. An unavailable runtime, thrown error, provider error, cancellation,
  or response that still cannot be parsed after the existing single repair attempt is
  a failure. It is never converted into a zero-mark or synthetic `ScoreResult`.
- Scoring prompt and response validation continue to use the shared rubric and
  `parseExamScore`. The maximum is the rubric total. Missing or invalid required
  evidence still follows the existing scoring rules; a valid low-confidence result with
  `needsReview` is a successful mark, not a failure.
- Scoring never shows a generation percentage or a generation Cancel control.

## Background Scoring During a Test

`StudyTools` owns a serial scoring queue and a per-question score state (not started,
queued, marking, marked, failed). Only one score request runs at a time; the next
question is already interactive while it runs.

- Leaving an answered written/drawing question, by Next or by Finish, snapshots that
  question plus its answer (typed text and/or image) and queues one job. A question has
  at most one active job or stored result. Changing an answer before leaving does not
  invoke the scorer; only the snapshot is marked.
- An unanswered written/drawing question is not sent to the model. It scores zero for
  the attempt, as an unanswered objective question does. That is a completed answer,
  not a failure and not retryable.
- Objective questions are still marked locally and immediately. They never enter the
  queue or wait on the model.
- A small, non-blocking status in the test view reports marking in progress, using the
  learner's language (for example, "Marking your answer..."). A failed job stays
  pending for Finish; the test flow does not stop, and no partial score is shown.
- A valid model score of zero is stored as a successful zero. Retry applies only to
  failed jobs.
- Explicitly leaving, cancelling, or replacing the test cancels its queued and in-flight
  score jobs; their results are discarded. They never update a different test or a
  finished attempt.

## Finishing and the Final Mark

Finish creates a snapshot of all current answers and runs the same queue. On the first
Finish press, the timer and duration stop, the completion time and duration are
captured, and, if marking must wait, the active test is saved with its paused timer.
Waiting for the model does not consume test time. Retrying a failure reuses that
snapshot and completion time; pressing Finish again after returning from a restored
unfinished test captures a new completion time while keeping the frozen duration.

- If every required model-marked answer has already been marked (or none needed the
  model), the attempt is finalized immediately as before.
- Otherwise the test view becomes a scoring state until the queue settles. It shows
  marking progress only, such as "Marking your answers... 2 of 4 marked". It does not
  show a final mark, a provisional mark, a grade, or the result card yet, and does not
  offer Cancel as a way to abandon marking. Next is no longer relevant in this state.
- If every job succeeds, the attempt is finalized once. Its total and section totals use
  canonical marks, including the zero values for unanswered items. The attempt and the
  cleared `activeTest` are written together, activity is recorded once, and the existing
  final-result view appears with the final mark.
- If any job fails, the remaining jobs still settle, then the view shows a failure state
  naming the unmarked question numbers and one "Retry marking" action. No final mark is
  shown, no attempt is saved, no activity is recorded, and `activeTest` still holds the
  answers. Retry queues only the failed questions, using their original snapshots, and
  returns to the same scoring state. A successful retry finalizes the attempt once.
- Repeated Finish or Retry activation while a request is in flight is ignored. There is
  no retry control while scoring is progressing or after it succeeds.
- If the learner leaves during scoring or after a failure, in-flight requests are
  cancelled and only the active test remains. Returning restores the unfinished test
  with its answers and frozen timer. Since in-memory score results are not persisted,
  finishing again recomputes all required marks and appends one attempt only after they
  all succeed.

## Implementation Boundaries

- `src/examSchema.ts`: canonical question-mark helper, canonical marks during full and
  partial parsing, and a pure normalization helper for papers and active tests.
- `src/StudyTools.tsx`: replace the sequential finish loop and fallback-to-zero scoring
  with the scoring queue, score states, finish states, single finalization, and
  canonical totals. Remove the Next/Finish blocking that belongs only to paper
  generation; keep Finish/Retry re-entrancy guards.
- `src/AiPanel.tsx`: expose a score-specific request whose result distinguishes success
  from failure, with request-local events and no generation progress or shared
  generation/chat request state. Generation retains its current path and offline
  fallback.
- `src/reading-tools.css`: compact in-test marking/failure line and the finish
  scoring/failure presentation in existing light/dark styles.
- No persisted schema is needed for pending or failed scores. A stored attempt exists
  only after every required mark succeeded; its questions and totals already use the
  canonical marks.

## Verification

- Schema tests: objective, theory, essay, and drawing questions with conflicting model
  marks parse to 1/10/50/20, and `totalMarks`, section totals, and partial papers agree.
  A legacy paper or active test normalizes for a new run without changing its stored
  source or an old attempt's recorded result.
- Request tests: score requests work while paper generation is streaming, their events
  never change generation progress, provider and parse failures return failure without
  a synthetic score, and cancelling or settling one request does not affect the other.
- Component tests: Next shows the next question while marking continues; Finish waits
  in the scoring state and shows no final result early; success saves one attempt and
  records activity once; failure shows Retry only for failed questions, saves nothing,
  and retains the active test; retry succeeds and finalizes once; valid zero and
  `needsReview` results count as marked; unanswered written questions are zero without a
  model call; double activation cannot duplicate jobs or attempts; leaving cancels
  requests without losing answers.
- Run the targeted Vitest files, then `npx vitest run`, `npx tsc --noEmit`,
  `npm run build`, `npm run smoke`, and `npm run smoke:local-exam` before committing.
