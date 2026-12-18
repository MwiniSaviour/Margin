# Fast Deterministic Exam Answer Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reject unsupported AI-generated exam answers using local deterministic checks, remove the extra critique model call, and render a structured correct-answer lead with correct-option highlighting.

**Architecture:** Add `src/examValidation.ts` as a pure validator that normalizes the supplied document once and checks each question’s source, key agreement, and answer support. Make `parseExamPaper` strict about missing sources and contradictory MCQ signals, keep legacy resolution only for saved papers, and rewrite the exam response pipeline to resolve after one call or one batched repair followed by silent dropping. Update `StudyTools` to derive answer leads from structured keys and highlight the key after answering.

**Tech Stack:** TypeScript, React, Vitest, jsdom, Electron Node prompt helpers, existing Vite build.

## Global Constraints

- Normal generation must make one model call. No critique/verifier model call.
- Do not trade accuracy for speed; validation never calls a provider.
- New AI true/false questions are rejected; saved and fallback true/false papers still render.
- Keep saved papers, scoring rubrics, records, early start, streaming progress, and stage independence intact.
- Preserve original `question-N` ids across partial, final, repaired, and shortened papers.
- Do not add new exam output fields.
- Follow existing code style, comments only for why, and run targeted Vitest, `npm test`, `npx tsc --noEmit`, `npm run build`, and `npm run smoke`.

---

### Task 1: Deterministic validator

**Files:**
- Create: `src/examValidation.ts`
- Create: `src/examValidation.test.ts`

**Interfaces:**
- Produces: `normalizeExamText(text: string): string`, `positiveOptionIndexes(options: string[], text: string): Set<number>`, `positiveOptionLetterIndexes(text: string, optionCount: number): Set<number>`, `uniqueOptionIndex(options: string[], text: string): number | null`, `explicitOptionIndex(options: string[], value: unknown): number | null`, `optionContradiction(options: string[], keyIndex: number, text: string): number | null`, `containsBoundaryPhrase(haystack: string, needle: string): boolean`.
- Produces: `createExamValidator(documentText: string): ExamDocumentValidator` with `check(question)`, `failures(paper)`, and `filter(paper)`; `validateExamQuestion(question, documentText)` is a convenience wrapper.
- `ExamQuestionFailure` is `{ index, number, id, reason }`; `filter(paper)` returns `{ paper: ExamPaper | null, failures }` with totals/blueprint recomputed and ids unchanged.

- [ ] **Step 1: Write failing validator tests**

```ts
import { describe, expect, it } from "vitest";
import { createExamValidator, normalizeExamText } from "./examValidation";
import type { ExamQuestion, ExamPaper } from "./examSchema";

const source = "The hexadecimal equivalent of binary 101101101 is 365.";
const mcq = (overrides: Partial<ExamQuestion> = {}): ExamQuestion => ({
  id: "question-1", kind: "mcq", section: "objective", prompt: "What is 101101101 in hexadecimal?",
  page: 1, source, marks: 1, options: ["273", "270", "269", "267"], correctIndex: 0,
  explanation: "The correct answer is 365.", ...overrides,
});
const doc = "Digital logic notes. The hexadecimal equivalent of binary 101101101 is 365. It is written 0x16D.";

it("rejects the screenshot fixture", () => {
  const check = createExamValidator(doc).check(mcq({ correctIndex: 3, explanation: "The correct answer is 267." }));
  expect(check).toMatchObject({ ok: false });
});

it("accepts a supported MCQ", () => {
  const check = createExamValidator(doc).check(mcq({
    options: ["365", "273", "270", "267"], correctIndex: 0, explanation: "365 is stated in the source.",
  }));
  expect(check).toEqual({ ok: true });
});

it("normalizes case, Unicode quotes, dashes and whitespace", () => {
  expect(normalizeExamText("  “Don’t — STOP”  ")).toBe("\"don't - stop\"");
  expect(createExamValidator("[Page 1]\nThe “cell” — divides.").check(mcq({
    source: "the \"CELL\" - divides.", options: ["divides", "grows"], correctIndex: 0,
    explanation: "The quote names divides.", prompt: "Which process?",
  }))).toEqual({ ok: true });
});

it("rejects missing, fabricated, short, ellipsis and page-marker sources", () => {
  for (const bad of ["", "Page text", "The hex value is 365...", "The hex value is 365. (p. 2)", source + " extra"]) {
    expect(createExamValidator(doc).check(mcq({ source: bad })).ok).toBe(false);
  }
});

it("requires exactly one positive key option in the source and respects numbers", () => {
  expect(createExamValidator("The value is 267.").check(mcq({ options: ["2", "4"], correctIndex: 0, source: "The value is 267." })).ok).toBe(false);
  expect(createExamValidator("The value is 270.").check(mcq({ options: ["267", "270"], correctIndex: 0, source: "The value is 270." })).ok).toBe(false);
  expect(createExamValidator("It is 365, not 267.").check(mcq({ options: ["365", "267"], correctIndex: 0, source: "It is 365, not 267." })).ok).toBe(false);
  expect(createExamValidator("It is 365, not 267.").check(mcq({ source: "It is 365, not 267." })).ok).toBe(false);
  expect(createExamValidator("It is 365, not 267.").check(mcq({ options: ["365", "267"], correctIndex: 0, source: "It is 365, not 267." })).ok).toBe(true);
});

it("rejects contradicting explanation and true/false generation", () => {
  expect(createExamValidator(doc).check(mcq({ explanation: "273 is the answer." })).ok).toBe(false);
  expect(createExamValidator(doc).check(mcq({ source: "The hexadecimal equivalent of binary 101101101 is 365.", kind: "truefalse", options: undefined, correctIndex: undefined, correctBoolean: true })).ok).toBe(false);
});

it("checks objective answers, open-item sources, and partial filtering with stable ids", () => {
  const ok = createExamValidator(doc).check(mcq({ kind: "objective", options: undefined, correctIndex: undefined, answer: "365", explanation: "Stated on page 1." }));
  expect(ok).toEqual({ ok: true });
  const bad = createExamValidator(doc).check(mcq({ kind: "objective", options: undefined, correctIndex: undefined, answer: "366" }));
  expect(bad.ok).toBe(false);
  const theory = createExamValidator(doc).check(mcq({ kind: "theory", section: "theory", options: undefined, correctIndex: undefined, rubricId: "theory-short", criteria: ["Knowledge"] }));
  expect(theory).toEqual({ ok: true });
  const paper = { id: "p", mode: "quiz", examType: "basic", title: "T", instructions: "", questions: [mcq({ id: "question-1" }), mcq({ id: "question-3", source: "not in document" })], totalMarks: 2, blueprint: { objective: 2, theory: 0, practical: 0 }, generatedAt: 1, model: "", reviewNotes: [] } as ExamPaper;
  const filtered = createExamValidator(doc).filter(paper);
  expect(filtered.paper?.questions.map(q => q.id)).toEqual(["question-1"]);
  expect(filtered.paper?.totalMarks).toBe(1);
  expect(filtered.failures[0].id).toBe("question-3");
});
```

- [ ] **Step 2: Run the validator test to verify RED**

Run: `npx vitest run src/examValidation.test.ts`
Expected: FAIL because `./examValidation` cannot be resolved.

- [ ] **Step 3: Implement `src/examValidation.ts`**

Implement normalization (NFKC, lowercase, curly quotes to straight quotes, dash variants to `-`, whitespace collapse), wrapping-quote stripping, 12 non-whitespace minimum, ellipsis and page-marker rejection, verbatim substring check, prompt-equality rejection, boundary/negation-aware option indexing, MCQ key/source/explanation checks, objective answer boundary check, new true/false rejection, and `createExamValidator` paper filtering with recomputed `totalMarks`/`blueprint` while preserving ids.

- [ ] **Step 4: Run validator tests to verify GREEN**

Run: `npx vitest run src/examValidation.test.ts`
Expected: PASS.

---

### Task 2: Strict exam parser and stable partial ids

**Files:**
- Modify: `src/examSchema.ts`
- Modify: `src/examSchema.test.ts`

**Interfaces:**
- Consumes Task 1 helpers from `./examValidation`.
- Preserves legacy `resolvedMcqCorrectIndex` for saved papers and deterministic fallback.

- [ ] **Step 1: Update/add failing schema tests**

Change `src/examSchema.test.ts` to assert:
```ts
it("fails a new paper with a missing source instead of falling back to the prompt", () => {
  expect(parseExamPaper(paper([{ ...question("objective", 1, 1), source: "" }]), expectedQuiz))
    .toMatchObject({ ok: false, error: expect.stringMatching(/no source/) });
});
it("rejects a contradictory correctAnswer or explanation instead of repairing the key", () => {
  expect(parseExamPaper(paper([question("mcq", 1, 1, { options: ["2", "4"], correctIndex: 1, correctAnswer: "2" })]), expectedQuiz))
    .toMatchObject({ ok: false, error: expect.stringMatching(/correctAnswer|correctIndex/) });
  expect(parseExamPaper(paper([question("mcq", 1, 1, { options: ["2", "4"], correctIndex: 1, explanation: "The answer is 2, not 4." })]), expectedQuiz))
    .toMatchObject({ ok: false, error: expect.stringMatching(/explanation/) });
});
it("keeps raw-index ids in partial parsing even when an earlier question is invalid", () => {
  const raw = `{"questions":[${JSON.stringify(question("mcq", 1, 1, { source: "" }))},${JSON.stringify(question("objective", 2, 1, { source: "Valid phrase for two" }))}]}`;
  const partial = parsePartialExamPaper(raw, { mode: "quiz", examType: "standard", count: 5, pageCount: 3 });
  expect(partial?.questions.map(q => q.id)).toEqual(["question-2"]);
});
```
Keep legacy coverage for `resolvedMcqCorrectIndex` with a saved MCQ whose correctIndex contradicts explanation.

- [ ] **Step 2: Run schema tests to verify RED**

Run: `npx vitest run src/examSchema.test.ts`
Expected: FAIL on new source, contradiction, and partial-id assertions.

- [ ] **Step 3: Implement strict parsing**

In `src/examSchema.ts`, import Task 1 helpers, require `raw.source` (no prompt/explanation/definition/snippet fallback), treat `correctIndex` as authoritative, fail on a present non-matching `correctAnswer`, fail when the explanation positively names another option, and assign partial parser ids from the raw question index so invalid questions leave gaps. Remove local duplicate helper implementations.

- [ ] **Step 4: Run schema tests to verify GREEN**

Run: `npx vitest run src/examSchema.test.ts src/examValidation.test.ts`
Expected: PASS.

---

### Task 3: Remove critique and add one-call/repair/drop pipeline

**Files:**
- Modify: `src/AiPanel.tsx`
- Modify: `src/AiPanel.test.ts`

**Interfaces:**
- Consumes `createExamValidator`, `ExamDocumentValidator`, `ExamQuestionFailure` from `./examValidation`.
- `ExamRequest.phase` is `"paper" | "repair" | "score"`; carries `validator?`, `original?`, `failures?`.
- Exports `finishExamResponse`, `groundedPartialPaper`, `fallbackExamAfterRepair`; removes `critiqueAskOptions`, `critiquePrompt`, `reviewNotesFrom`.

- [ ] **Step 1: Rewrite failing pipeline tests**

Replace critique tests with:
```ts
it("resolves a valid quiz after one ask with no critique request", () => {
  const options = examOptions();
  options.document.text = "The passage names mitosis as cell division.";
  const resolve = vi.fn();
  const ref = { current: { ...examRequest("paper", 0, resolve), options: options as never, messages: [{ role: "user" as const, content: "Generate" }] } };
  const stream = { current: JSON.stringify(validPaper()) };
  const ask = vi.fn();
  expect(finishExamResponse(ref, stream, "request-1", ask, undefined, createExamValidator(options.document.text))).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ questions: [expect.objectContaining({ id: "question-1" })] }));
  expect(ref.current).toBeNull();
});
it("sends one batched repair listing every failed question and reason", () => {
  // valid paper with two questions; second has fabricated source
  // expect ask called once, phase repair, attempts 1, message contains both? only failed number/prompt/kind/reason
});
```
Add cases for:
- repair response resolves after validation passes;
- repair still invalid drops only failed questions and keeps ids/totals;
- unusable repair falls back to original minus failed questions;
- empty drops and standard blend loss return clear errors;
- partial filter exposes only validated questions with stable ids;
- transport failure after repair falls back through `fallbackExamAfterRepair`, while initial transport failure still resolves null.

- [ ] **Step 2: Run pipeline tests to verify RED**

Run: `npx vitest run src/AiPanel.test.ts`
Expected: FAIL on removed critique helpers and new behavior.

- [ ] **Step 3: Implement pipeline**

Remove critique helpers/phase and review-note parser. Precompute `createExamValidator(text)` in `generateTestPaper`, pass it in every `ExamRequest` and partial call. In `finishExamResponse`, parse paper; run blueprint, grounding, page/prompt diversity, then deterministic validation; if valid resolve directly; on failures send one batched repair with failed numbers/prompts/kinds/reasons and full paper JSON; on repair failure/drop recompute marks/blueprint; on unusable repair fall back to original minus stored failures; fail clearly when empty or section blend is invalid. Filter streaming partials through the validator before `onPartial`. Update `runExamAsk`/`showError` to use `fallbackExamAfterRepair` only for repair transport errors.

- [ ] **Step 4: Run pipeline tests to verify GREEN**

Run: `npx vitest run src/AiPanel.test.ts`
Expected: PASS.

---

### Task 4: Explanation lead and correct-option highlighting

**Files:**
- Modify: `src/StudyTools.tsx`
- Modify: `src/StudyTools.test.ts`
- Modify: `src/reading-tools.css`

**Interfaces:**
- Produces: `answerLeadFor(question)`, `stripDuplicateAnswerLead(question, explanation)`, `ExplainDetail.lead`.

- [ ] **Step 1: Update/add failing UI tests**

```ts
it("shows the green answer lead before the explanation and strips a duplicate model lead", async () => {
  const question = { ...mcq, explanation: "The correct answer is A — Alpha. Alpha is named in the passage." };
  const detail = explainFor(question);
  expect(detail.lead).toBe("The correct answer is A — Alpha.");
  expect(detail.explanation).toBe("Alpha is named in the passage.");
});
it("highlights the correct option after a wrong answer and keeps the wrong selection red", async () => {
  await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([mcq]) });
  await click(button("Start quiz"));
  const choices = [...container.querySelectorAll(".study-choices button")];
  await click(choices[1]);
  expect(choices[0].classList.contains("correct")).toBe(true);
  expect(choices[1].classList.contains("wrong")).toBe(true);
});
it("renders true/false and objective leads but no lead for written items", () => {
  expect(answerLeadFor({ ...mcq, kind: "truefalse", correctBoolean: false })).toBe("The correct answer is False.");
  expect(answerLeadFor(objective)).toBe("The correct answer is Mitosis.");
  expect(answerLeadFor(essay)).toBe("");
});
```
Update the old "highlights only the chosen wrong MCQ option red" test, and add review assertions that `.study-answer-lead` appears before `.study-explain-text`, `Answer:` is absent, and local quiz leads use the stored choice.

- [ ] **Step 2: Run UI tests to verify RED**

Run: `npx vitest run src/StudyTools.test.ts`
Expected: FAIL because lead helpers and highlighting are missing.

- [ ] **Step 3: Implement UI changes**

Add the lead helpers in `StudyTools.tsx`, include `lead` and cleaned explanation in `explainFor`, render the lead in feedback and review with `Explanation:`, remove the review `Answer:` line, and mark the correct MCQ/true-false option after answering. Add `.study-answer-lead` color styling in `src/reading-tools.css`.

- [ ] **Step 4: Run UI tests to verify GREEN**

Run: `npx vitest run src/StudyTools.test.ts src/AiPanel.test.ts`
Expected: PASS.

---

### Task 5: Prompt and request contract

**Files:**
- Modify: `electron/ai-prompt.cjs`
- Modify: `src/examSchema.ts` (`EXAM_GENERATION_RULES` if needed)
- Modify: `scripts/ai-prompt.test.ts`
- Modify: `scripts/test-exam-generation.mjs`

**Interfaces:**
- `isResponseFormat({ kind: "critique" })` is false; no critique instructions.

- [ ] **Step 1: Update/add failing prompt tests**

In `scripts/ai-prompt.test.ts`, replace true/false shape assertions with:
```ts
it("requires answer-bearing source quotes and omits truefalse generation", () => {
  for (const compact of [false, true]) {
    const exam = examInstructionsFor({ kind: "exam", mode: "exam", examType: "standard", count: 4 }, undefined, compact);
    expect(exam).toMatch(/source/i);
    expect(exam).toMatch(/exact.*copied|verbatim/i);
    expect(exam).toMatch(/states the answer|answer.*source/i);
    expect(exam).toMatch(/ellips/i);
    expect(exam).toMatch(/300/);
    expect(exam).not.toMatch(/truefalse items/i);
    expect(exam).not.toMatch(/correctBoolean/);
    expect(exam).toMatch(/mcq.*objective|objective.*mcq/i);
    expect(exam).toMatch(/correctAnswer.*agree|agree.*correctIndex/i);
    expect(exam).toMatch(/must not name a different option|must not name another option/i);
    expect(exam).toMatch(/do not start.*explanation.*correct answer is/i);
    expect(exam).toMatch(/calculation|outside knowledge/i);
  }
});
it("rejects the removed critique response format", () => {
  expect(isResponseFormat({ kind: "critique" })).toBe(false);
  expect(validResponseFormat({ kind: "critique" })).toBe(false);
  const plain = chatRequest("m", { ...doc, responseFormat: { kind: "critique" } }, [turn]);
  expect(plain.instructions).not.toMatch(/reviewing an exam paper|critique/i);
});
```
Update `scripts/test-exam-generation.mjs` the same way: critique format false, no critique pass test, `allowedKindsFor` compatibility remains, prompt asserts new source and MCQ rules.

- [ ] **Step 2: Run prompt tests to verify RED**

Run: `npx vitest run scripts/ai-prompt.test.ts` and `node scripts/test-exam-generation.mjs`
Expected: FAIL on critique acceptance and old prompt wording.

- [ ] **Step 3: Implement prompt changes**

Remove critique format handling and instructions from `electron/ai-prompt.cjs`. In full and compact exam instructions, require a concise exact answer-bearing quote within 300 characters, no ellipses/page markers, no calculations or outside knowledge unless the source states the result, exact `correctAnswer` agreeing with `correctIndex`, no different option in the explanation, only `mcq`/`objective` for new objective items, and no explanation starting with “The correct answer is”. Keep `examPaperTranscript` unchanged.

- [ ] **Step 4: Run prompt tests to verify GREEN**

Run: `npx vitest run scripts/ai-prompt.test.ts` and `node scripts/test-exam-generation.mjs`
Expected: PASS.

---

### Task 6: Verification and commit

- [ ] **Step 1: Run targeted tests**

Run: `npx vitest run src/examValidation.test.ts src/examSchema.test.ts src/AiPanel.test.ts src/StudyTools.test.ts scripts/ai-prompt.test.ts`
Expected: PASS.

- [ ] **Step 2: Run full verification**

Run: `npm test`, `npx tsc --noEmit`, `npm run build`, `npm run smoke`, `node scripts/test-exam-generation.mjs`
Expected: all pass.

- [ ] **Step 3: Inspect diff and commit**

Stage only the feature files listed above, excluding `.firecrawl/`, `.impeccable/review/*.png`, `release2/`, `release3/`, `release7/`, and commit with a concise user-visible message. Push after the commit.
