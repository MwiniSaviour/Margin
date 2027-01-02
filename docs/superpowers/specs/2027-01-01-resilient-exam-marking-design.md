# Resilient Exam Marking and Immediate Completion Design

Date: 2027-01-01

## Problem

Finishing a test still waits for every written or drawing answer to be marked. If one
mark fails, Finish stays blocked and the whole test is covered by a global failure card
with a single "Retry marking" action. The learner cannot see the completed test, its
already-marked answers, or its achievement card until every model request succeeds.

Marking also uses only the currently selected model. A failure stays failed until the
learner finishes and retries manually: the background score queue does not try another
capable model, including another installed local model. A request that cannot use the
selected model can therefore delay marking for the rest of the test even when another
model is available immediately.

The previous design intentionally stored nothing until every mark succeeded. That made
a failed mark block completion and protected totals from unmarked answers. Persisting an
explicit pending attempt removes the need for that block: completion and a final mark
can be separate, while an unmarked answer remains unknown rather than becoming a zero.

## Goals

- Complete a test immediately on Finish, with a clearly provisional completion view
  while any mark is still outstanding.
- Put the manual "Retry marking" action on each answer that still needs it instead of
  blocking the whole test with one global failure card.
- Retry failed background marking immediately through other capable models, following
  an explicit local-first or cloud-first order from the starting model.
- Bound automatic retries so one answer cannot consume requests indefinitely, while a
  manual retry can start another bounded pass.
- Persist outstanding marks across leaving and reopening the test, and update the same
  attempt in place as marks arrive.
- Keep partial attempts out of scores, achievements, insights, activity, and attempt
  counts, so unfinished marks never count as zeros or as a complete result.
- Keep the existing canonical marks, rubric rules, direct image marking, and serial
  scoring queue.

## Relationship to the Previous Design

This design keeps the marking rules, canonical mark scale, drawing inputs, direct
vision-model marking, and separation of paper generation from scoring defined in
`2026-12-31-incremental-exam-scoring-design.md`.

It replaces three earlier rules:

- Finish no longer waits for every mark before showing the result. The scoring state and
  global failure gate described under "Finishing and the Final Mark" are removed.
- A pending attempt is persisted instead of keeping only the unfinished `activeTest`.
- A failed job retries automatically through other capable models before it waits for a
  manual retry.

Paper generation keeps its own request, progress, cancellation, and failure behaviour.
A paper-generation failure is still a generation error, not a pending mark.

## Completion and Marking Lifecycle

Finishing stops the timer and takes one immutable snapshot of the questions and answers,
as before. Locally marked objective answers and unanswered answers are final immediately.
Any model-marked answer that already has a valid `ScoreResult` keeps that result.

- If every required answer has a valid mark, Finish follows the existing final path: the
  completed attempt is saved, activity is recorded once, and the normal achievement view
  appears.
- Otherwise, Finish creates a **pending attempt** containing the snapshot, valid results
  obtained so far, and one pending entry for each answered written or drawing question
  without a valid mark. The pending attempt is saved and `activeTest` is cleared in the
  same write. The completion view opens immediately.
- An in-flight scoring request for that snapshot is aborted when the attempt is created.
  Its already-issued request counts toward the question's automatic budget. The question
  is pending, and any remaining automatic attempts continue in the new attempt's queue.
  A queued request that was never issued does not count.
- Automatic marking then continues for the pending attempt. Each valid result is written
  to that same attempt. When the last mark arrives, the attempt becomes complete in
  place: pending state is removed, final totals are recomputed, and activity is recorded
  once. No second attempt is created.
- If all automatic work stops before a mark arrives, the attempt remains pending and that
  question waits for the learner's manual "Retry marking" action. Completion is not
  revoked or blocked.

The attempt's questions and answers are frozen after Finish. A retry reuses the saved
snapshot; it never edits the answer.

## Pending Presentation

While any answer is pending, the completion view must stay visibly provisional.

- The achievement card uses a neutral "Test submitted" state rather than an
  accomplishment grade. It shows the marks assessed so far and how many answers are
  still being marked, for example "12 marks checked so far · 2 answers still marking".
  It does not show a percentage, grade band, tier, rosette, pass/fail judgement, or
  celebratory copy. Unmarked answers are not included as zero marks.
- Answers with valid marks show their normal marked result and feedback. A low-confidence
  mark with `needsReview` is still a valid mark and keeps its existing feedback.
- A pending answer shows a compact progress state while its request is queued or
  running. When automatic work cannot continue, it shows a "Retry marking" button in that
  answer's card, with a short reason only when it helps the learner act (for example,
  that no vision-capable model is connected). It does not use "needs attention" or a
  global error card.
- The normal final achievement view replaces the provisional card in place as soon as
  the last mark arrives. No navigation or new attempt is needed.
- The test history shows a pending attempt separately as "Marking" with the number of
  unanswered marks and a control to open it. It never shows its partial subtotal as a
  final "x of y marks" result or as a completed attempt. Opening it returns to the same
  completion view and resumes its automatic queue. Completed history rows keep their
  current behaviour.
- A pending attempt can be deleted only by an explicit history action, which also stops
  its requests. Starting a new test removes neither the pending attempt nor its marks.

## Automatic Marking, Retry, and Fallback

### Serial Queue and Immediate Retry

The scoring queue still runs at most one scoring request at a time. Local models can
share the same GPU and memory, so fallback does not introduce parallel scoring.

A failed job is re-enqueued at the front of the serial queue, ahead of questions that
have not been attempted, unless it is waiting for the learner. A retry never interrupts
the current request; it is the next request. Several failed jobs keep their failure
order. This applies during the test as well as on a pending attempt: a background
failure does not wait for Finish to try another model. Finish, leaving, or deletion may
still abort an in-flight request as described above and below.

The in-test queue and the pending-attempt queue are the same logical queue. Changing an
answer before Finish cancels or supersedes the job for the old snapshot; the new snapshot
starts with its own marking state. After Finish, answers and their marking state are
frozen.

### Request Budget

The automatic budget belongs to one question's submitted answer snapshot.

- An automatic pass allows one initial model request and at most two further model
  requests: three issued requests in total. Every actual model request counts, whether
  it goes to the starting model, a fallback model, or the same-model JSON repair. No
  other hidden retry exists.
- Routes skipped before a request is sent for being disconnected, missing, or known
  incapable do not count as requests. A provider rejection after a request was sent does.
- The count is saved before a request is issued; if that save fails, the request is not
  sent. A request cancelled by leaving, replacing, or closing the test still consumed
  its request. Reloading therefore cannot restore a spent automatic budget.
- When the automatic budget is spent or no eligible route remains, the question waits in
  the manual state. A learner-initiated "Retry marking" resets the budget for that
  question and starts one new automatic pass. Repeated clicks while it is queued or
  running are ignored.
- Requests issued while the answer was being marked during the test carry into the
  pending attempt if Finish is pressed before the answer gets a valid mark.

### Outcomes

A valid score, including a valid zero or a valid low-confidence `needsReview` result,
always ends marking for that question. It never triggers a fallback. Failures are
classified from structured transport/provider results, not by matching display text.

| Outcome | Same route | Another route | Notes |
| --- | --- | --- | --- |
| Image is unsupported by the model/provider | No | Yes | Record the route as rejected for this question; a known text-only model is skipped before any request. |
| Response has no usable score: invalid JSON, missing or invalid marks, refusal, empty output | Only through the single same-model repair, when no untried capable alternative remains | Yes, before repair | The repair keeps its existing prompt and counts as a request. An unreadable response after repair is not retried again automatically. |
| Transient failure: timeout, network interruption, rate limit, server error, busy or unresponsive local runtime | Only when no untried capable alternative remains | Yes | The next request is queued immediately. There is no hidden backoff or extra retry. |
| Provider authentication or configuration rejection, missing model, or unavailable endpoint | No | Yes, other healthy connected routes | That provider or endpoint is unavailable for the rest of this pass. Other connected providers or local runtimes may still mark the answer. |
| Missing document, unreadable answer, source page that cannot be rendered, or malformed request | No | No | Another model cannot repair the input. Stop without sending a request and wait for manual retry after the input can be built. |
| Cancelled because the learner left, replaced the test, or deleted the attempt | No | No | Discard the late result. An issued request stays counted; stored pending state decides whether it resumes automatically. |

Authentication failures never retry the same provider or model. Skipping an unconfigured
provider before a request is not a retry. Cancellation never becomes a failed mark.

### Capable Routes and Order

A route identifies a model on a specific runtime or provider. Capability is computed
separately from the transport:

- Text answers need a working chat model. Any connected chat model, local or cloud, is
  eligible.
- Written-answer images and drawings require both an image-capable transport and a model
  known to accept images. Provider catalogs and runtimes are the source of that
  knowledge: Ollama capabilities, bundled and phone model metadata, OpenRouter's input
  modalities, and provider model metadata. A model-name pattern may suggest or default
  a choice but is not proof of capability for automatic fallback.
- A custom or other runtime that does not report capabilities can be attempted when the
  learner selected that model for scoring. It is not an automatic fallback candidate
  until its capability is known from provider metadata, confirmed by an image-marking
  success, or the learner explicitly designates it as a vision-capable model. A model
  that rejects an image is remembered as rejected for that question.
- A model known to be text-only is never sent an image, even when it is the selected
  model. If no verified image-capable route exists and the selected route is not
  eligible to be tried, the answer waits for a manual retry with an actionable message.

The candidate order depends only on where the starting route is and the requirement:

1.  **Start local:** the selected route; other verified capable models on the same local
    endpoint or runtime; verified capable models on the other enabled local runtimes,
    including the bundled and phone runtimes; then verified capable connected cloud
    routes.
2.  **Start cloud:** the selected route; other verified capable models from the same
    provider; then verified capable routes from the other connected providers.

Local endpoints keep their saved order with the selected endpoint first. Cloud providers
use the existing `PROVIDERS` order with the selected provider first. Models within one
provider or catalog keep the catalog's order; no quality ranking is guessed. Each route
appears at most once. Image questions filter automatic fallback positions to verified
image-capable routes; the selected route may still be tried once when its capability is
unknown, as described above. Text answers may use any chat route. A cloud-started chain
does not fall back to local models.

The route plan is rebuilt from current settings and availability before each request.
Routes that are disconnected, missing, known incapable for the required input, or
already rejected for this question are skipped without issuing a request. A learner who
fixes a connection or selects a different model can therefore retry successfully without
restarting the app. If no eligible route remains, the question moves to the manual state.
Manual retry recomputes the plan from the new configuration, resets the automatic budget,
keeps image-capability rejections, and drops transient failures. If there is still no
eligible route, it issues no request and leaves the button available with the reason.

## Persisted Pending Attempts

A test attempt gains one optional marking field. Attempts without it are complete,
including every saved attempt written before this change.

```ts
interface PendingMark {
  questionId: string;
  automaticRequests: number; // 0 to 3 for the current automatic pass
  next: "auto" | "manual";
  lastError?: string;
  rejectedRoutes?: string[]; // routes that rejected this question's required input
}

interface AttemptMarking {
  pending: PendingMark[];
}

interface TestAttempt {
  // existing fields remain unchanged
  marking?: AttemptMarking;
}
```

- A pending attempt stores every answered model-marked question without a valid result
  as a pending entry. `scoreResults` contains only real results; no zero placeholder is
  written for an unmarked answer. The attempt's total is the full canonical paper total.
  Its current correct count is only the marks already assessed, and is never published
  as a result while marking is pending.
- Objective answers, unanswered answers, and any already-marked answers keep their
  existing final treatment. Answers with a pending entry are the only marks outstanding.
- Pending entries are updated in place. A valid result adds its `ScoreResult` and
  criterion/section contribution and clears that pending entry. Once `pending` is empty,
  the marking field is removed, final totals and metadata (`correct`, section totals,
  criterion totals, image count, assisted flag) are computed from the complete attempt,
  and the attempt is saved atomically. Activity, `quizAttempts`, and `lastAttempt` change
  only at this completion point, once, using the submission's original `completedAt` and
  frozen duration.
- The route progress is persisted with the pending entry. Before a request is issued,
  its incremented count is saved. `next: "auto"` means resuming the attempt may continue
  automatically within the remaining budget. `next: "manual"` waits for the button.
  Queued and running are live queue states and are not persisted; only the budget and
  whether automatic continuation is allowed are. Loading an interrupted auto entry
  schedules it again if it has budget and an eligible route; otherwise it becomes manual.
  `rejectedRoutes` stores stable route identities, not ephemeral process ports,
  credentials, or display labels.
- Pending requests are rebuilt from the saved snapshot and document when marking
  resumes. Rendered source pages, prompts, and credentials are not stored in the
  attempt.

### Statistics and Visibility

A pending attempt is visible only in test history and its completion view. It is
excluded from every completed-result consumer:

- achievement tiers and totals, latest-attempt-per-series selection, and learning health
  accuracy and attempt counts;
- `quizAttempts`, `lastAttempt`, study insights, and activity records;
- any history count, average, or label presented as a completed result.

A previous completed attempt in the same series remains the counted result while a new
pending retake exists. When the pending attempt completes, it becomes the latest result
of that series exactly like any newly completed attempt.

The existing limit of 20 completed attempts applies only to completed attempts. Pending
attempts are always retained until they complete or the learner deletes them, so a run
of new tests cannot silently discard an unfinished mark.

### Validation and Data Safety

- Missing `marking` is the only default, and means complete. No migration rewrites old
  attempts.
- A present but malformed pending record fails closed: loading does not drop the pending
  entry, mark the attempt complete, or replace it with empty data. The stored record is
  left intact and the normal saved-data error is surfaced so the learner can restore a
  backup instead of losing marks.
- A valid pending record has a non-empty `pending` list, unique question IDs that belong
  to the attempt and are not already marked, an integer request count in range, and a
  valid next state. Pending state is written atomically with each new result or budget
  change. A result is applied only after that save succeeds; a failed save is surfaced
  and leaves the previous stored and visible state pending rather than showing an
  unsaved mark as complete.
- Multiple pending attempts per document are allowed. Each resumes only when opened.
  Only one scoring request from the document runs at a time across its active queues.
- Leaving or closing the view, or opening another attempt, aborts the previous view's
  in-flight request and drops late results; the pending attempt remains. Reopening it
  resumes automatic entries with budget. Manual entries remain manual.

## Implementation Boundaries

- A new pure scoring-routing module builds capable routes in the order above and
  classifies failures. It does not depend on React or Electron APIs. Capacity filtering
  and budget decisions use plain metadata so the complete policy is unit-testable.
- Provider/runtime capability metadata is carried through their existing catalog and
  local-status shapes into the renderer. Preserve OpenRouter input modalities instead of
  discarding them, read Ollama capabilities during model discovery, and carry bundled
  and phone vision metadata. Capability fields are optional for existing callers.
  Provider and runtime transports map rejections and transient errors to stable failure
  codes through IPC; prompts and credentials do not cross that boundary as metadata.
- `src/AiPanel.tsx` exposes a score request for an explicit target route and returns a
  validated `ScoreResult` or a structured failure. It continues to own source-page
  rendering, prompt construction, shared score validation, and the existing single
  same-model repair prompt. It does not choose fallback models itself.
- `src/StudyTools.tsx` owns the serial queue, finish snapshot to pending attempt,
  automatic retry scheduling, per-question manual state, in-place updates, and completion
  view. Finishing never waits for model work or shows the old global failure card.
- `src/study.ts` owns the optional pending schema, validation, add-or-update helpers,
  completed-attempt filtering, completion finalization, and the history-cap rule.
  Completed-only helpers are shared by achievements, learning health, and study insight
  calculations instead of each caller reimplementing the check.
- `src/testAchievement.ts`, `src/learningHealth.ts`, and study insight aggregation use
  completed attempts only. Test history uses all attempts but renders pending entries
  separately.
- `src/TestAchievementCard.tsx` gains the provisional pending presentation. Completion
  question cards render in-progress and manual-retry states, and `src/reading-tools.css`
  styles them in the existing light and dark themes.
- The only persisted additions are the optional attempt marking field and any optional
  capability metadata held by existing caches. No score, question, or answer format
  changes.

## Verification

- Routing tests: local starts produce selected, same-endpoint, other-local, then cloud
  capability-filtered order; cloud starts stop at other connected providers; text and
  image requirements filter differently; a selected unknown model may be tried while
  automatic fallbacks require known capability; a known text-only model never receives
  an image. Connectivity, model availability, route identity, catalog order, and route
  rejection are covered.
- Retry tests: one pass issues at most three requests across routes and repair; repair is
  used only after alternatives and counts toward the limit; transient failures move to
  another route or retry the same route only when none exists; a provider rejection
  skips that provider without retrying it; input/render failures and cancellation issue
  no fallback; skipped routes do not consume the budget; manual retry resets the budget
  while retaining capability rejections and ignoring repeated clicks.
- Queue tests: failures are re-enqueued ahead of untouched jobs without preempting the
  in-flight request; at most one document scoring request runs at once; an in-test retry happens
  before Finish; a Finish during an in-flight request saves the attempt immediately,
  counts that request, and continues from the remaining budget; leaving drops late
  results and reopening resumes only auto entries with budget.
- Persistence tests: Finish with outstanding marks writes the pending attempt and clears
  `activeTest` atomically, with no activity or completed attempt count; results update
  the same attempt until one completion save records activity and increments counts once.
  Reload resumes auto work and never exceeds the saved budget. Existing attempts without
  the field remain complete with identical scores; malformed pending data fails closed
  and stays in storage; pending entries survive the 20-completed-attempt history cap.
- Statistics tests: pending attempts are absent from achievements, latest-series
  selection, learning health, insights, activity, `quizAttempts`, and `lastAttempt`; a
  prior completed attempt in the same series still counts; after completion the new
  result replaces it once. Unanswered written questions still score zero without
  becoming pending, and a valid marked zero stays a successful mark.
- Component tests: Finish immediately shows the provisional card and returns marked
  answers normally; no global failure panel or grade/tier appears while pending; a
  pending question's Retry button appears only when automatic work cannot continue;
  manual retry shows an in-progress state and ignores repeated clicks; the last result
  changes the same view to the final achievement card. Pending history rows are not
  presented as final results, and opening one resumes its queue.
- Integration tests cover capability metadata from Ollama, OpenRouter modalities,
  bundled/phone metadata, and unknown custom endpoints, plus a local-to-cloud fallback
  and a manual retry after a configuration change. Paper-generation failure and progress
  tests remain unchanged.
- Run the targeted Vitest files, then `npx vitest run`, `npx tsc --noEmit`,
  `npm run build`, and `npm run smoke` before committing.

## Out of Scope

- Changing paper-generation failure handling, retries, progress, or cancellation.
- Re-marking a completed attempt, editing an answer after Finish, or offering a manual
  score editor.
- Automatically asking a second model to review or verify a valid score.
- Running model requests in parallel, downloading models, or repairing provider
  credentials and local endpoints automatically.
- Changing rubrics, marking prompts unrelated to the existing single repair, canonical
  marks, section calculations, grade bands, or achievement thresholds.
- Marking unanswered written or drawing questions as pending. They remain completed zero
  answers, as before.
- Counting, charting, or displaying a partially marked attempt as a completed result.
- Background processing across app restarts without opening the pending attempt, or
  synchronizing attempts between devices.
