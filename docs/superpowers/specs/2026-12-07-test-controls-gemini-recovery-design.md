# Test controls, Gemini recovery, and grounded general knowledge

Date: 2026-12-07
Status: Approved for implementation

## Problem

Two issues were reported after the Test-section feature landed:

1. An active quiz/exam has no explicit End or Cancel control in the header row beside `Practice quiz / Practice examination`. Users must answer every question to finish, or silently lose work by switching modes.
2. Cloud Gemini answers failed first with “model does not exist” and then, with Native Web enabled, with “Gemini rate limit or quota exceeded” even though the same key/model works in other apps.

The user also clarified that when the document lacks context for a term, the assistant should acknowledge the gap, answer from relevant general knowledge, and include brief examples.

## Decisions

- **End** finishes the active test now: score answered items, record the attempt and insights, and open review.
- **Cancel** asks for confirmation, then abandons the active test without recording history or activity.
- Both buttons are mode-scoped and appear only while a test is running and not in review.
- Native Gemini Web uses Google Search grounding, which has a separate 1,500 requests/day per-project limit on Gemini 3+ Developer API. A 429 there is not the normal model quota.
- On a grounding-quota failure before any answer text is streamed, retry the same question without Web and show a precise notice. If text was already streamed, show the precise error instead of duplicating output.
- On a model-not-found error, clear the stale saved model, fall back to the first model from the provider list, and retry once.
- General-knowledge fallback is allowed in normal Ask AI answers, but exam/test generation remains document-grounded so it does not invent examinable facts.

## Research basis

Google AI Studio rate limits are per project, not per key. Grounding with Google Search has a separate daily limit, and spend-based limits also return 429/RESOURCE_EXHAUSTED. Sources: `documents/aistudio.google.com/docs/rate-limits`, `documents/aistudio.google.com/docs/google-search`.

## UI changes (`src/StudyTools.tsx`)

- In `.study-mode-row`, immediately after `Marking criteria`, add:
  - `End quiz / End examination` → `void finishTest()`, disabled while `scoring`.
  - `Cancel quiz / Cancel examination` → confirmation dialog → `resetTestState()`.
- Reuse `testLabels()` so wording follows the active mode. Add `aria-label` with the same mode-scoped text.
- Preserve the existing review flow and mode toggle behavior.

## Provider changes

### Gemini (`electron/gemini.cjs`)

- Classify 404/not-found detail as `MODEL_NOT_FOUND` with an explicit message.
- Classify 429/RESOURCE_EXHAUSTED during a Native Web request as `WEB_GROUNDING_QUOTA` with message: “Google Search grounding quota reached for this project. Continuing from the document only.”
- In `ask`, if a grounding-quota error occurs and no delta text was emitted, emit a `notice` event and retry once with `webSearch: false`.
- If text was already emitted, throw the precise error; never stream a second answer after partial output.

### Shared model recovery (`src/AiPanel.tsx`)

- Handle `MODEL_NOT_FOUND` from any cloud provider: clear `margin:ai-model:<provider>`, fetch that provider's model list, save the first valid id, notify the user, and retry the original request once.
- Do not retry more than once and do not clear a manually typed model on unrelated errors.

### Prompt rules (`electron/ai-prompt.cjs`)

Replace the current generic fallback line with:

> If the document does not answer the question or a key term is absent, first acknowledge that the document does not cover it. Then answer from general knowledge that is clearly relevant to the document's topic, clearly label that general knowledge, and include two or three brief examples with one-sentence explanations.

Keep document citations for document facts and keep study/exam JSON-only instructions overriding prose rules.

## Tests

- `src/StudyTools.test.ts`: End scores/records and opens review; Cancel confirmation abandons with no history; labels follow quiz/exam mode.
- `scripts/test-gemini.cjs`: model-not-found classification, grounding-quota notice + no-web retry, no retry after partial output.
- `scripts/ai-prompt.test.ts`: general-knowledge acknowledgement/example rule present in normal instructions and absent from exam JSON instructions.
- `src/AiPanel.test.ts`: stale model recovery retries once with fallback id.
- `npx tsc --noEmit` and full vitest.

## Implementation split

- **Agent A — Test controls only:** `src/StudyTools.tsx`, `src/StudyTools.test.ts`, optional `src/reading-tools.css`.
- **Agent B — provider/prompt/recovery:** `electron/gemini.cjs`, `electron/ai-prompt.cjs`, `electron/ai.cjs`, `src/AiPanel.tsx`, `src/GeminiSettings.tsx`, `src/OpenRouterSettings.tsx`, `src/CustomEndpointSettings.tsx`, `scripts/test-gemini.cjs`, `scripts/ai-prompt.test.ts`, `src/AiPanel.test.ts`.

No overlap. User-owned uncommitted files (`src/App.tsx`, `src/ImageViewer.tsx`, `src/assistantActions.css`, `scripts/smoke-*.mjs`, `scripts/screenshots.mjs`) must not be touched.
