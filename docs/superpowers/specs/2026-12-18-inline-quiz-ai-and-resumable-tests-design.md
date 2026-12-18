# Inline Test Ask AI and Resumable Tests Design

Date: 2026-12-18

## Problem

In the Test tool, asking AI for help with an answer hands the prompt to the full AI Chat tab. That leaves the question, takes over the assistant conversation, and makes the help feel like navigating away from the test. The three quiz help actions are also inconsistent: the answer-feedback action is labelled "Ask AI", while the two review actions say "Continue in Ask AI".

Separately, test progress lives only in `StudyTools` local state. When the component unmounts — switching to AI Chat or another Study tab, closing Ask AI, or changing documents — the active test disappears. Returning to Test shows the setup screen instead of the unanswered and answered questions.

## Goals

- Replace quiz/review AI navigation with a small temporary chat directly below the feedback or explanation that triggered it.
- Label every quiz/review help action `Ask AI`.
- Make an unfinished test resumable per document until it is completed or explicitly discarded.
- Preserve existing study records and never silently replace malformed persisted test data.
- Keep the AI chat feature, quiz scoring, exam review, and existing Study tools unchanged.

## Out of Scope

- Saving temporary Ask AI test-help turns into chat history or notes.
- A new AI settings/provider flow; the helper uses the user's existing configured AI runtime.
- Changing quiz generation, scoring rubrics, timers, history limits, or answer reconciliation.
- Resuming a completed review session or preserving temporary chat turns across questions.

## Inline Ask AI

### Entry Points and Behaviour

- `StudyTools` owns the inline chat request state for the currently displayed question.
- The answer-feedback `Ask AI`, the expanded review explanation `Ask AI`, and the review `Ask AI` action all open the same compact chat under that action. None calls into `AiPanel` to switch tabs.
- Opening Ask AI immediately sends an explanation request for that question; the user does not need to type a first prompt. The chat shows a thinking state, streams the assistant response, supports follow-up messages, and provides Stop, Retry after failure, and Close.
- Closing with X or Escape, choosing Next, changing question, finishing/cancelling the test, or switching away from the displayed question discards the temporary chat. A request still streaming is cancelled with the active request id.
- Enter sends; Shift+Enter inserts a newline; IME composition does not send.
- The existing full AI Chat conversation and history remain untouched.

### Context and Prompting

The initial request is grounded in the question and includes, where available:

- test mode and exam type, question number, kind, marks, prompt, options, source page, and source excerpt;
- the selected answer in readable form (choice text, True/False, typed text, or an image-answer note);
- the canonical correct answer/key and explanation;
- rubric criteria and, when the item has been scored, criterion marks, total earned/maximum marks, and scorer notes;
- whether the selected answer was credited, using the same objective/review scoring data the feedback UI uses.

The prompt tells the model to explain why the selected answer is correct or wrong and cite the relevant page. When the credit result conflicts with the selected answer — for example, a wrong option or response was credited as correct — the model must state the mismatch explicitly before explaining the relevant content. For written/drawing items not yet scored, the prompt says the item is not yet marked rather than inventing a mark.

### Implementation Boundaries

- Add a focused temporary test-help component and shared transient-ask helper for resolving the saved provider/runtime/model and streaming an answer. `QuickDiscuss` and the test helper should use the shared request/stream plumbing rather than duplicate provider-selection logic.
- Keep transient requests isolated by a unique request id and independent event filtering, so a full AI Chat stream or another helper cannot capture the test-help response.
- Reuse the existing message/prompt helpers for readable answers and any focused prompt builder in `StudyTools`/`examSchema`; do not duplicate scoring rules.
- Retire the `AiPanel.continueTestInAskAI` tab-switch handoff route. `StudyTools` no longer needs a full-chat continuation callback for quiz help.
- Style the chat as a compact inset panel under the feedback card, matching the current Ask AI test UI in light/dark themes, with streaming text wrapping and a bounded height so the Next/Finish control remains reachable.

## Resumable Active Test

### Persisted Shape

Add an optional `activeTest` field to the per-document study record. The field is additive and absent in older records. A validated active session contains:

- mode, exam type, and the ordered test questions (including a generated paper's question data so resume does not depend on regenerating);
- the current question index and all recorded answers, including the current selection/input;
- the test's paper id when present;
- timer values needed to resume: remaining milliseconds, deadline (or null while paused), suggested duration, and displayed minutes;
- accumulated active duration for the attempt's `durationMs`.

Persist one active test per document. A completed attempt is still appended to quiz history and activity exactly once; the active session is cleared in the same save that records the result. Explicit cancel clears the active session only after the existing discard confirmation.

### Save and Restore

- Local state remains the UI's source of truth; changes to active-session fields are serialized through the existing study save queue.
- On `StudyTools` load for a document, validate and restore any `activeTest` after study data arrives. Restoring sets the test into running mode at the saved index with its answers, current answer/feedback, mode/type, questions, and timer state.
- A running timer resumes against its absolute deadline (time continues while the user is in another tab, panel, document, or has restarted the app); a paused timer remains paused. Accumulated active time is restored for the final duration.
- Switching to another Study tab may keep local state, but the durable record makes the result independent of mounting. Reopening Ask AI, switching documents, or restarting restores the test.
- Starting a new test, retaking, or replacing the active session requires confirmation when an unfinished session exists. Closing/leaving never clears the session.
- If the stored `activeTest` is present but malformed, do not treat it as absent or overwrite it with an empty session. Preserve the raw record, show a clear load error, and refuse destructive replacement until the user addresses it.

### Storage Safety

- `getDocumentStudy` accepts records without `activeTest`; legacy and existing quiz/exam history, flashcards, summaries, and last-attempt data keep loading unchanged.
- Validation accepts only finite, bounded values and the same answer/question shapes already used by tests. Invalid nested values are rejected as a malformed active session rather than partially restoring a corrupt state.
- Add regression tests proving old records still load, active sessions round-trip, and malformed sessions are preserved/reported.

## Verification

- Component tests cover: inline Ask AI rendering and `Ask AI` labels, no tab switch/full-chat write, streaming/follow-up/stop/error, prompt grounding including a wrong-answer-credited-correct mismatch, and transient state clearing.
- Component/storage tests cover: persistence round-trip, legacy record compatibility, corrupted session fail-closed behaviour, automatic restore after remount, answer/index/timer restoration, completion clearing, and confirmation before replacement/cancel.
- Run targeted Vitest files during development, then full `npm test`, `npx tsc --noEmit`, `npm run build`, and `npm run smoke` before committing.
