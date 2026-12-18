# Exam Answer Verification and Explanation Lead Design

Date: 2026-12-18

## Problem

Small local models such as `qwen2.5:1.5b` generate objective questions whose answer keys and explanations can be wrong. In the reported case, the question asks for the hexadecimal equivalent of binary `101101101`; the options are `273`, `270`, `269`, and `267`, while the true value is `365` (`0x16D`). The explanation claims `267`, and no option is correct.

The current pipeline does not catch this class of error and is slower than necessary:

- `parseQuestion` checks shape, option uniqueness, and key/option agreement, but never checks whether the answer is supported by the source (`src/examSchema.ts:412`).
- `parseQuestion` can hide a bad key by letting `correctAnswer` or the explanation override `correctIndex`, so contradicting signals are silently reconciled (`src/examSchema.ts:438`).
- `ungroundedExamQuestions` only checks term overlap with the document, not whether the source quote is real or states the answer (`src/examGrounding.ts:15`).
- After every generated paper, the app asks the same model to critique its own paper while the key and explanation are visible (`src/AiPanel.tsx:266`, `src/AiPanel.tsx:311`). That is an extra full model call, it slows local generation, and a weak model can repeat the same mistake.
- After answering, the feedback UI colors only the selected option and shows the free-form explanation (`src/StudyTools.tsx:1486`, `src/StudyTools.tsx:1546`). It does not reliably lead with the correct answer, and it does not reveal the correct option when the learner chose a wrong one.
- The review Explain panel shows the explanation before the answer (`src/StudyTools.tsx:1362`).

## Goals

- Validate every AI-generated objective answer before the paper is exposed using **instant deterministic source checks**, not an extra model call.
- Require each answer to be explicitly stated in a verbatim source quote: for MCQ, the correct option text must appear in that quote; for short-answer items, the answer must appear in that quote.
- Reject conflicting MCQ signals instead of silently choosing one. The supplied `correctIndex`, `correctAnswer`, explanation, and source quote must agree.
- Remove the existing same-model critique call from exam generation so the normal path makes **one model call instead of two**.
- If validation fails, make one batched replacement request for the failed questions; if they still fail, drop them and continue with a shorter paper.
- Keep early start and streaming progress: deterministic checks run locally on each completed streamed question, so no verification waiting stage is added.
- Render a green “The correct answer is …” lead from the structured answer key before the explanation, in both feedback and review.
- Highlight the correct option after answering, even when the learner selected a wrong option.
- Preserve existing study records, scoring rubrics, saved-paper compatibility, and theory/essay/drawing handling.

## Out of Scope

- Retroactively verifying or rewriting already-saved papers and quiz history.
- Model-based answer verification. A same-model verifier would add another slow call and still share the generator's blind spots.
- Generating `truefalse` items with AI. A true/false claim cannot be deterministically verified from a source quote without a semantic model call, so new AI papers use `mcq` and `objective` for objective items instead. Saved papers and the deterministic fallback may still contain and render `truefalse` items.
- Verifying theory, essay, or drawing answers, which have no single answer key; their rubric scoring is unchanged.
- Adding deterministic math/calculator tools. Calculation-only questions are rejected for low-capability models unless the source states the answer.
- Changing provider/model settings, web search, or the local model catalog.
- Adding a model-evaluation benchmark script. The reported screenshot becomes a regression fixture instead.

## Deterministic Source Validation

### Pipeline Position and Cost

Validation runs after the paper passes the existing parse, blueprint, source-grounding, and page/prompt diversity checks, and before the paper is resolved or exposed. There is no critique stage and no verifier request.

The normal path is one generation call plus synchronous local checks. A failed check may trigger one batched replacement call; a repaired paper is validated again. Thus the normal case is faster than today's paper-plus-critique flow, and the worst case is no slower than today's flow.

Precompute the normalized document text once per generation and reuse it for partial and final validation. Validation never calls the provider. `parsePartialExamPaper` already runs as text streams, so applying the same local check to completed partial questions adds no network latency.

### Source Quote Rules

Every new AI-generated question, including theory/essay/drawing, must have a `source` that is the exact supporting text from the document:

- `source` must be a contiguous verbatim substring of the supplied document text after case, Unicode, quote-style, dash-style, and whitespace normalization. Wrapping quote marks are ignored.
- The quote must contain at least 12 non-whitespace characters. Ellipses, page markers such as `(p. 3)`, and paraphrases are rejected.
- `source` must not be the question prompt itself or fall back to the prompt/explanation when the model omitted the quote. Change the new-paper parser so a missing `source` fails instead of using those fallbacks.
- The existing `source` field is reused; no new output field is added.

### Question Checks

`src/examValidation.ts` exposes a deterministic validator that returns either `{ ok: true }` or `{ ok: false, reason }` for one question, plus a paper-level helper that collects all failed indexes and reasons.

**All kinds**

- The source quote passes the verbatim-source rules above.
- For non-objective kinds, existing kind/rubric/blueprint checks remain the only answer checks.

**MCQ**

- The parser treats `correctIndex` as authoritative instead of replacing it from another field. For newly parsed papers, any disagreement fails the question:
  - `correctAnswer`, when present, must map to exactly one option and equal the key;
  - the explanation must not positively mention any option other than the key;
  - the explanation may mention the key or mention no option by letter/text.
- The source quote must positively mention exactly one option, using the existing boundary- and negation-aware option matching. That option must be the stored key. A quote that names no option, names multiple options, or names a different option fails.
- This catches the reported case: the options `273/270/269/267` do not appear in the source about `365`; a fabricated quote is not in the document; and a key/option mismatch fails the agreement check.
- Numeric matching must respect boundaries so option `2` is not found inside `267`, and `267` is not found inside `270`.

**Objective short answer**

- The normalized answer must appear as a boundary-delimited phrase in the source quote.
- The answer must be non-empty and the source quote must be present.

**True/false**

- New AI-generated `truefalse` questions fail validation with a reason telling the repair pass to use `mcq` or `objective` instead. This prevents serving unverified true/false items without paying for a model call.
- The parser, UI lead, and saved-paper handling continue to support `truefalse` from older papers and deterministic fallback content.

### Why This Does Not Trade Accuracy for Speed

- The old critique was a same-model extra call with the key visible; removing it removes a slow, unreliable check.
- The deterministic check is stricter for source-stated answers: the quote must actually exist in the document, must contain the answer, and must not contain a competing option. The reported wrong-key item cannot pass.
- Key/explanation contradictions now fail instead of being reconciled silently.
- True/false generation is restricted rather than served unverified.
- Prompt hardening reduces the number of items that need repair. The model is still required to answer only from explicitly stated source facts.

## Removing the Model Critique

- Remove the critique phase from the exam response pipeline. After parsing and deterministic validation pass, resolve the paper directly.
- Remove the critique prompt/request helpers and the `{ kind: "critique" }` response-format usage from the exam flow, and update prompt/request tests. Keep `examPaperTranscript` because the study UI uses it for context.
- `reviewNotes` comes only from deterministic parsing and validation notes; there are no model-written review notes.
- A valid quiz normally makes one `ask` call. This is the deliberate speed improvement.

## Repair and Drop

- If one or more questions fail validation and the request has not already used its repair attempt, send one repair request containing all failed question numbers, their prompts/kinds, the specific failure reasons, and the instruction to return replacements in the same order. The request uses the bounded `exam-repair` response format and returns only a `{"questions":[...]}` replacement list, not a full paper; the app merges replacements into the original positions before re-validating. Paper-level errors that are not tied to individual questions keep the full-paper repair path.
- Re-run parse, blueprint, grounding, pages/prompt diversity, and deterministic validation on the repaired paper.
- If the repair response is unusable (invalid JSON, wrong structure, or transport failure), fall back to the original paper with the failed questions removed instead of failing the whole generation.
- If any questions still fail after repair, drop those questions silently.
- Do not renumber surviving questions. Keep each question's original `question-N` id so an early-started partial paper keeps stable ids when the final paper arrives; gaps in ids are allowed.
- Recompute `totalMarks` and `blueprint` after drops. The paper may be shorter than requested.
- If no questions survive, fail generation with a clear error instead of showing an empty paper.
- If drops leave a standard paper without both objective and theory content (or otherwise violate the section blend), fail generation with a clear error instead of showing an invalid paper.
- Provider transport errors and Stop/close behavior remain as today: they fail or cancel the generation rather than silently dropping questions.

## Prompt Hardening

Update both full and compact exam instructions:

- Set `source` to a concise exact sentence or phrase copied from the document that explicitly states the answer, within the existing 300-character field limit. For MCQ, the correct option text must appear in that quote. Do not paraphrase, use ellipses, or include page markers in `source`.
- Questions that require calculation or outside knowledge must not be generated; numeric questions are allowed only when the source states the result.
- For MCQ, `correctAnswer` must be the exact option text and must agree with `correctIndex`. The explanation must not name a different option.
- Use only `mcq` and `objective` for objective items in newly generated AI papers; do not emit `truefalse`.
- Do not start the explanation with “The correct answer is …”; the UI renders that lead from the structured key.
- Do not add new fields or change the JSON shape. The `source` field already exists.

The prompt encourages compliant output, but deterministic validation is the enforcement layer.

## Exposure and Progress

- Keep the existing streaming progress indicator and early start. No “Checking question X of N” stage is added.
- Filter partial streamed papers with the same deterministic validator before passing them to `onPartial`; only validated questions are exposed for early start.
- Keep question ids stable across partial and final papers so early-started questions are not duplicated or renumbered when the final paper arrives.
- Existing saved papers remain readable and keep their stored keys; no migration or retroactive check is performed.

## Explanation Lead and Option Highlighting

### Answer Lead

Add a small helper that derives the lead from the structured key, not from model prose:

- MCQ: `The correct answer is D — 267.` (or `The correct answer is D.` when the option text is empty).
- True/false: `The correct answer is True.` / `The correct answer is False.` for saved or fallback items.
- Objective short answer: `The correct answer is <answer>.`.
- Local deterministic quiz questions use the choice at the stored answer index in the same form.
- Written, essay, and drawing items have no single correct answer; do not render a “correct answer” lead. Keep their existing explanation and criteria presentation.

The lead is rendered with the existing `--answer-correct` color. The explanation follows under an `Explanation:` label. If an explanation starts with a duplicate answer statement naming the same key (for example “The correct answer is D…”), remove that leading sentence before rendering; do not remove text that names a different answer, because that indicates a data problem.

In `StudyTools`:

- Add the lead at the top of the post-answer feedback card and before the explanation in the review `Explain` panel.
- Replace the current trailing `Answer: ...` line in the review panel with the lead so the answer is not repeated.
- Keep the existing `Ask AI`, page link, and Next/Finish actions unchanged.

### Correct Option Highlight

After `answer !== null` in the running quiz, mark options as follows:

- the option at `resolvedMcqCorrectIndex` (or the stored answer for local quiz questions) gets the `correct` class, whether or not it was selected;
- the selected option gets `wrong` when it differs from the correct option;
- unanswered quizzes do not reveal the correct option.

Apply the same rule to true/false buttons. Review mode already highlights every correct option and keeps its current behavior.

## Test Plan

- `src/examValidation.test.ts`:
  - the screenshot fixture (`101101101`, options `273/270/269/267`, key and explanation naming `267`) fails;
  - a supported MCQ with a verbatim quote naming exactly the key option passes;
  - missing, fabricated, paraphrased, ellipsis, page-marker, and too-short quotes fail;
  - a quote naming multiple options, a negated option, or a different option fails;
  - `2` is not matched inside `267`, and `267` is not matched inside `270`;
  - key/`correctIndex`/`correctAnswer`/explanation contradictions fail;
  - true/false is rejected for new AI generation;
  - objective short-answer source checks pass and fail correctly;
  - case/whitespace/quote/dash normalization and valid theory/essay/drawing source checks pass;
  - partial validation filters invalid questions and preserves stable ids.
- `src/examSchema.test.ts`:
  - contradictory MCQ keys fail parsing for new papers instead of being silently reconciled;
  - legacy `resolvedMcqCorrectIndex` behavior remains covered for saved papers;
  - partial parser ids stay stable.
- `src/AiPanel.test.ts`:
  - a valid quiz resolves after one `ask` call and never sends a critique request;
  - validation failure triggers one batched repair request with all failed question numbers and reasons;
  - repair pass resolves; repair still invalid drops the failed questions; unusable repair falls back to dropping from the original paper;
  - all questions dropped and invalid standard section blends produce clear errors;
  - partial questions are filtered before exposure; stable ids survive final merge;
  - provider transport errors and cancellation still fail/cancel generation.
- `src/StudyTools.test.ts`:
  - feedback and review show the green lead before the explanation;
  - the correct option is highlighted after a wrong answer;
  - duplicate model-written answer leads are stripped;
  - true/false, objective, local quiz, and written items render the right lead (or no false “correct answer” for open items);
  - the current `Answer:` line is no longer duplicated in review.
- Prompt/request tests:
  - full and compact exam prompts require an answer-bearing `source` quote, omit `truefalse` from new AI objective kinds, and keep the source-stated-answer rule;
  - no critique format or verifier format is sent by the exam flow;
  - `{ kind: "critique" }` removal/update is covered wherever the request validator is tested.
- Run targeted Vitest files during development, then `npm test`, `npx tsc --noEmit`, `npm run build`, and `npm run smoke` before committing.

## Limitations

- Deterministic validation proves that a quote is real and contains the key; it cannot prove semantic entailment for arbitrary prose or catch a real but irrelevant quote. The prompt still instructs the model to use the sentence that states the answer.
- True/false AI generation is disabled because it cannot be deterministically source-verified without an extra model call. Saved and fallback true/false items remain supported.
- Theory, essay, and drawing content still relies on rubric scoring rather than a single answer key.
- No saved papers are retroactively checked.
