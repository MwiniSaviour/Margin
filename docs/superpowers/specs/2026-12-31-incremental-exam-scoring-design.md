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

Drawing marking has a separate gap. Every drawing rubric awards label marks, so every
drawing is treated as requiring labels even when the question did not ask for them. The
marking prompt omits rubric guidance and sends the learner's drawing without the
reference page it should be judged against. Offline scoring drops the image entirely,
and no check ensures the chosen model can inspect an image.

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
- Drawing questions state only whether labels are required, never a list of required
  parts. Mark labels and accuracy against the document, accepting a correct alternative
  approach.
- Mark drawings directly offline through a vision-capable local omni model as well as
  through a capable online model, without depending on one dedicated VLM or silently
  discarding the drawing.

## Out of Scope

- Changing existing rubric weights, grade bands, or non-drawing marking instructions.
- Choosing or bundling one fixed vision model, or treating the chat vision-description
  path as the drawing marker.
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
| `drawing` | its drawing rubric's applicable criteria | up to 20 |

- A shared helper derives marks from the question kind and resolved rubric. For a
  drawing, the applicable criteria depend on whether labels are required (see Drawing
  Questions and Marking). The parser uses the helper for every question before deriving
  `totalMarks` and checking the blueprint. A mark value or paper total supplied by the
  model never determines the maximum. Partial paper parsing uses the same rule.
- The marking prompt, `ScoreResult`, and a question's marks all use that helper and the
  same applicable criteria. A valid mark can be any value from zero to that maximum.
- Test totals, section totals, the finish result, and review cards use the same
  canonical values. There is no second maximum taken from the stored question.
- Saved papers are not edited. When an older saved paper or active test has marks that
  differ from the canonical values, the test run normalizes its in-memory questions and
  totals once, so a new attempt made from it is consistent. Its answers, index, and
  timer are preserved. Existing completed attempts keep their recorded totals and
  scores.
- A drawing question carries `labelsRequired: boolean`. When it is true, the full
  rubric applies and a drawing is out of 20. When it is false, label-only criteria are
  removed from both the earned and maximum marks. With the current rubrics this makes a
  biological drawing out of 15 (excluding its 5 label marks) and a general drawing out of
  16 (excluding its 4 label marks); a technical drawing stays out of 20 because labels
  are only one aspect of its presentation criterion and their absence is not penalized.
  When labels are required, all three are out of 20.

## Drawing Questions and Marking

Drawing questions record one generated requirement: `labelsRequired`. The paper
generator must set it and must not list required parts or components (for example, hands
or head); it must only state whether the drawing should include labels. When labels are
required, the learner sees an explicit label instruction with the question (for example,
"Draw and label..."); the requirement is never hidden in the rubric. If a parsed or
saved drawing question lacks the field, it is treated as not requiring labels unless its
visible prompt explicitly asks the learner to label, so no unstated expectation is
imposed.

- **Labels:** When labels are required, label accuracy is marked against the correct
  labels for the structure the learner actually drew, grounded in the relevant document
  page and source text. Accept equivalent label wording or notation and correct labels
  for a valid alternative drawing; incorrect or irrelevant labels earn no label marks.
  Existing label-line and placement requirements still apply.
- **No labels required:** Label-only criteria are removed from the question's criteria
  and maximum as described under Mark Scale. Composite criteria (such as presentation or
  overall annotation) retain their marks but must not deduct for missing labels or
  annotations. They score only the applicable qualities.
- **Accuracy:** Drawing accuracy is judged for correctness, accuracy and required
  conventions against the question and document. A correct answer that uses a different
  valid depiction, orientation, arrangement or approach from the source is accepted;
  pixel similarity is not required. The marker must not demand components the question
  does not require.
- **Marker inputs:** The request carries the learner's drawing image, any typed notes,
  the question, source excerpt, rubric criteria and `guidance`, extracted document text,
  and the rendered source-page image containing the question. The source-page image is
  the visual reference for labels and accuracy; both images travel in the same marking
  request to the selected model. If the reference page cannot be rendered, drawing
  marking fails and can be retried rather than grading the drawing without that
  reference. `parseExamScore` accepts exactly the applicable criteria and its maximum
  equals their total.
- **Vision capability:** Image input is a property of the selected model, not a
  hardcoded provider allowlist or one dedicated VLM. Any configured scoring model that
  accepts images can mark drawings directly: a multimodal online model or a local omni
  model with vision. For local scoring, the normal marking request carries the images
  through the local runtime; a text description from `visionDescribe` is not a
  substitute for direct marking. Where a runtime exposes model capabilities, the app
  uses them; otherwise it attempts the real image request and treats an image
  rejection as unsupported. A model that cannot inspect images causes a visible marking
  failure asking for a vision-capable model; it never drops the drawing and marks the
  typed note or document text as if that were the drawing. Chat's existing vision flow
  is unchanged.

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

- `src/examPatterns.ts`: mark label-only criteria (currently biological and general
  labels) so their applicability follows `labelsRequired`; keep weights otherwise
  unchanged. Add a helper for a drawing question's applicable criteria and maximum.
- `src/examSchema.ts`: add `labelsRequired` to drawing questions and its prompt-based
  missing-field fallback, apply it to canonical marks and applicable rubric criteria,
  include `EXAM_GENERATION_RULES` guidance against listing required components, and
  validate score evidence against only the applicable criteria.
- `src/StudyTools.tsx`: replace the sequential finish loop and fallback-to-zero scoring
  with the scoring queue, score states, finish states, single finalization, and
  canonical totals. Show effective drawing maxima and any explicit label instruction;
  remove the Next/Finish blocking that belongs only to paper generation; keep
  Finish/Retry re-entrancy guards. Replace the image-marking note that names only
  online providers.
- `src/AiPanel.tsx`: expose a score-specific request whose result distinguishes success
  from failure, with request-local events and no generation progress or shared
  generation/chat request state. Build drawing prompts with rubric guidance,
  `labelsRequired`, document-grounded labels and the alternative-approach rule; render
  and send the source page together with the learner's drawing. Replace the
  provider-only image gate with model-capability handling. Generation retains its
  current path and offline fallback except for the drawing-question rules.
- `src/ai.ts`, `electron/ai.cjs`, `electron/local-runtime.cjs`, and
  `electron/preload.cjs`: carry the required image(s) through the normal scoring ask
  path for image-capable local and online models. Keep local vision probes/reporting
  where available, and make an image-rejection failure explicit. Do not route marking
  through `visionDescribe` or expose a second prompt to a text-only model when an image
  was dropped.
- `src/reading-tools.css`: compact in-test marking/failure line and the finish
  scoring/failure presentation in existing light/dark styles.
- The only persisted question field added is `labelsRequired` on drawing questions.
  No persisted schema is needed for pending or failed scores. A stored attempt exists
  only after every required mark succeeded; its questions and totals already use the
  canonical marks.

## Verification

- Schema tests: objective, theory and essay questions with conflicting model marks
  parse to 1/10/50; drawings parse to 20 when labels are required and to the applicable
  total (15 biological, 16 general, 20 technical) when they are not; missing legacy
  flags follow the visible prompt; and `totalMarks`, section totals and partial papers
  agree. A legacy paper or active test normalizes for a new run without changing its
  stored source or an old attempt's recorded result.
- Drawing tests: generation and repair prompts set `labelsRequired` without listing
  components; marking prompts include rubric guidance, label requirements and the
  alternative-approach rule; applicable criteria exclude label-only criteria and
  composite criteria do not deduct for missing labels; score parsing rejects evidence
  for inapplicable criteria.
- Request tests: score requests work while paper generation is streaming, their events
  never change generation progress, provider and parse failures return failure without
  a synthetic score, and cancelling or settling one request does not affect the other.
  Drawing score requests carry both the learner's drawing and reference page to the
  selected model. An image-capable local model receives the images through the normal
  local ask path; a model or runtime that rejects images produces a clear failure and
  never a text-only drawing result.
- Component tests: Next shows the next question while marking continues; Finish waits
  in the scoring state and shows no final result early; success saves one attempt and
  records activity once; failure shows Retry only for failed questions, saves nothing,
  and retains the active test; retry succeeds and finalizes once; valid zero and
  `needsReview` results count as marked; unanswered written questions are zero without a
  model call; double activation cannot duplicate jobs or attempts; leaving cancels
  requests without losing answers.
- Run the targeted Vitest files, then `npx vitest run`, `npx tsc --noEmit`,
  `npm run build`, `npm run smoke`, and `npm run smoke:local-exam` before committing.
