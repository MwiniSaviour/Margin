# Exam Answer Verification and Explanation Lead Design

Date: 2026-12-18

## Problem

Small local models such as `qwen2.5:1.5b` generate objective questions whose answer keys and explanations can be wrong. In the reported case, the question asks for the hexadecimal equivalent of binary `101101101`; the options are `273`, `270`, `269`, and `267`, while the true value is `365` (`0x16D`). The explanation claims `267`, and no option is correct.

The current pipeline does not catch this class of error:

- `parseQuestion` checks shape, option uniqueness, and key/option agreement, but never checks whether the answer is true (`src/examSchema.ts:412`).
- `parseQuestion` can accept a key that agrees with `correctAnswer` while the explanation names a different option, because the explanation is only consulted when no explicit answer exists (`src/examSchema.ts:438`).
- The critique pass asks the same model to review its own paper while the key and explanation are visible (`src/AiPanel.tsx:266`), so a weak model can repeat the same mistake.
- After answering, the feedback UI colors only the selected option and shows the free-form explanation (`src/StudyTools.tsx:1486`, `src/StudyTools.tsx:1546`). It does not reliably lead with the correct answer, and it does not reveal the correct option when the learner chose a wrong one.
- The review Explain panel shows the explanation before the answer (`src/StudyTools.tsx:1362`).

## Goals

- Independently verify every AI-generated objective question (`mcq`, `truefalse`, `objective`) before the paper is exposed.
- Require objective answers to be explicitly supported by a verbatim source quote, so low-capability models are not trusted to compute or infer answers.
- Repair or replace a failed question once; if it still fails, silently drop it and continue with a shorter paper.
- Never expose or let the learner start partially generated questions that may later be removed by verification.
- Render a green “The correct answer is …” lead from the structured answer key before the explanation, in both feedback and review.
- Highlight the correct option after answering, even when the learner selected a wrong option.
- Preserve existing study records, scoring rubrics, theory/essay/drawing handling, and saved-paper compatibility.

## Out of Scope

- Retroactively verifying or rewriting already-saved papers and quiz history.
- Verifying theory, essay, or drawing questions, which have no single answer key; their rubric scoring is unchanged.
- Adding deterministic math/calculator tools. Calculation-only questions are rejected for low-capability models unless the source states the answer.
- Changing the existing provider/model settings, web search, or local model catalog.
- Adding a model-evaluation benchmark script. The reported screenshot becomes a regression fixture instead.

## Independent Verification

### Pipeline Position

Verification runs after the paper has passed the existing parse, blueprint, grounding, page/prompt diversity, and critique/repair stages. It is the final gate before a paper is resolved and shown. Because it runs after critique repair, a later critique repair cannot reintroduce an unverified question.

For each objective question:

1. Build a sanitized verification request containing only:
   - the question prompt and marks/kind metadata needed to answer;
   - the options in a rotated order derived from the question id;
   - the page number and source context from the original document.
2. Do not include `correctIndex`, `correctAnswer`, the generated explanation, the generated `source` phrase as an answer hint, or any generator reasoning in the verification request. The verifier must solve the question independently from the source.
3. Run the verifier through the existing provider/model route so it works offline with a small local model. Use a smaller output budget than paper generation.
4. Parse the verifier result deterministically. A failed check is either a model disagreement or an unusable verifier response.

### Verifier Output

Add a dedicated `{ kind: "verify" }` response format to the prompt builder and the desktop request type. The verifier returns exactly one JSON object:

```json
{
  "supported": true,
  "answer": "exact option text",
  "evidence": "verbatim sentence or phrase copied from the source",
  "confidence": "high",
  "reason": "short justification"
}
```

Rules:

- For `mcq`, `answer` must be the exact text of one presented option, not a bare letter.
- For `truefalse`, `answer` is `True` or `False`.
- For `objective`, `answer` is the short answer phrase.
- `evidence` must be copied verbatim and contiguously from the document text, with no ellipses or paraphrase.
- `supported` is `true` only when the source itself states or directly supports the answer. If the answer requires calculation or outside knowledge that the source does not state, `supported` is `false` and `answer` is `none`.
- If none or more than one option is supported, `supported` is `false`.

### Deterministic Acceptance

A question passes only when all checks pass:

- `supported` is `true` and `confidence` is `high` or `medium`.
- `evidence` is non-empty, has at least 12 non-whitespace characters, and appears in the document text supplied to generation after case/whitespace normalization; page markers and ellipses are not accepted.
- The MCQ answer text maps to exactly one presented option, and mapping the rotation back yields the stored resolved key.
- A true/false answer matches the stored boolean key.
- An objective short answer matches the stored answer after existing answer normalization.
- The stored `correctIndex`, `correctAnswer`, and explanation do not contradict each other. Existing key reconciliation remains the first pass; verification must use the same resolved key the UI and scoring use.
- For MCQ, the resolved key must be a valid option index.

### Repair and Drop

- If a question fails because the verifier disagrees or evidence is missing, send one targeted replacement request containing only that question, the source context, and the specific failure reason. Ask for a corrected question of the same kind and marks whose answer is stated directly in the source, with valid options and an explanation that does not contradict the key.
- Re-run the full verification check on the replacement.
- If the replacement still fails, drop the question silently. Recompute `totalMarks` and `blueprint`; reassign question ids so they remain contiguous.
- If some questions survive, show the shorter paper. If none survive, fail generation with a clear error instead of showing an empty paper.
- If the verifier response itself is unusable, retry the verifier once; if it is still unusable, drop the question without a replacement request.
- Provider transport errors or cancellation fail/cancel the generation; they must not silently drop every question.
- Verification runs through the existing request lifecycle so Stop, closing the panel, or switching away cancels the active check.

### Prompt Hardening

Update both the full and compact exam instructions to require that every answer is explicitly stated in the source. Questions that require calculation or outside knowledge must not be generated; numeric questions are allowed only when the source states the result. The generator prompt also tells the model not to start the explanation with “The correct answer is …”; the UI renders that lead instead. Verification, not prompt wording, is the enforcement layer.

### Exposure and Progress

- Do not forward partial streamed questions as startable paper content for verified AI-generated papers. The learner may start only after verification completes.
- Show a checking stage such as “Checking question X of N” while verification runs.
- Preserve existing progress indicators and error states. If generation is stopped while partial unverified questions exist, do not offer those unverified questions as a paper.
- Existing saved papers remain readable and keep their stored keys; no migration or retroactive check is performed.

## Explanation Lead and Option Highlighting

### Answer Lead

Add a small helper that derives the lead from the structured key, not from model prose:

- MCQ: `The correct answer is D — 267.` (or `The correct answer is D.` when the option text is empty).
- True/false: `The correct answer is True.` / `The correct answer is False.`.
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

## Verification Plan

- `src/examVerification.test.ts`:
  - the screenshot fixture (`101101101`, options `273/270/269/267`, key and explanation naming `267`) fails verification;
  - a supported MCQ with a verbatim quote and a key matching the verifier passes;
  - a verifier answer that disagrees with the key fails;
  - a quote not present in the document fails;
  - a low-confidence or `supported: false` result fails;
  - option rotation maps exact text back to the correct original option;
  - true/false and objective short-answer checks pass/fail correctly;
  - key, `correctAnswer`, and explanation contradictions fail;
  - malformed verifier JSON is rejected.
- `src/AiPanel.test.ts`:
  - objective question verification phases: pass, mismatch → repair → pass, mismatch → repair → fail → drop;
  - all questions dropped → generation error;
  - invalid verifier output retry and provider error behavior;
  - partial questions are not exposed as startable before verification;
  - non-objective questions skip verification and keep existing critique behavior.
- `src/StudyTools.test.ts`:
  - feedback and review show the green lead before the explanation;
  - the correct option is highlighted after a wrong answer;
  - duplicate model-written answer leads are stripped;
  - true/false, objective, local quiz, and written items render the right lead (or no false “correct answer” for open items);
  - the current `Answer:` line is no longer duplicated in review.
- Prompt tests:
  - `{ kind: "verify" }` is accepted by the desktop request validator;
  - the verifier instructions require no key/explanation, exact option text, a verbatim quote, and `supported: false` for unstated or calculated answers;
  - full and compact exam prompts include the source-stated-answer rule.
- Run targeted Vitest files during development, then `npm test`, `npx tsc --noEmit`, `npm run build`, and `npm run smoke` before committing.
