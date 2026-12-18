import type { ExamPaper, ExamQuestion } from "./examSchema";

export type ExamQuestionCheck = { ok: true } | { ok: false; reason: string };

export interface ExamQuestionFailure {
  index: number;
  number: number;
  id: string;
  reason: string;
}

export interface ExamPaperFilterResult {
  paper: ExamPaper | null;
  failures: ExamQuestionFailure[];
}

export interface ExamDocumentValidator {
  check(question: ExamQuestion): ExamQuestionCheck;
  failures(paper: ExamPaper): ExamQuestionFailure[];
  filter(paper: ExamPaper): ExamPaperFilterResult;
}

const MIN_SOURCE_CHARACTERS = 12;
const ELLIPSIS = /…|⋯|\.\s*\.\s*\./;
const PAGE_MARKER = /(?:[\[(]\s*(?:(?:p|pp|pg)\.?|page)\s*\d+\s*[\])]|\b(?:p|pp|pg)\.\s*\d+\b)/i;
const NEGATION_BEFORE = /\b(?:not|never|no|cannot|can't|couldn't|won't|wouldn't|shouldn't|doesn't|don't|didn't|isn't|aren't|wasn't|weren't|rather than|instead of|unlike|except|excluding|wrong|incorrect)\b(?!\s+only\b)[^.!?;:]{0,32}$/i;
const NEGATION_AFTER = /^\s*(?:(?:is|are|was|were|would|can|could|may|might|should|must|seems?)\s+(?:be\s+)?)?(?:not|never|wrong|incorrect|false|cannot|isn't|aren't|wasn't|weren't|doesn't|don't|didn't)\b/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeBase(text: string): string {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036\u00AB\u00BB]/g, '"')
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-");
}

export function normalizeExamText(text: string): string {
  return normalizeBase(text).toLowerCase().replace(/\s+/g, " ").trim();
}

function stripWrappingQuotes(text: string): string {
  let value = text.trim();
  while (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'") || (first === "`" && last === "`")) {
      value = value.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return value;
}

function nonWhitespaceLength(value: string): number {
  return value.replace(/\s+/g, "").length;
}

function isNegated(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 48), start);
  const after = text.slice(end, end + 56);
  return NEGATION_BEFORE.test(before) || NEGATION_AFTER.test(after);
}

function letterIndex(letter: string): number {
  return letter.toUpperCase().charCodeAt(0) - 65;
}

function addLetterPositive(
  source: string,
  letter: string,
  start: number,
  end: number,
  optionCount: number,
  positive: Set<number>,
): void {
  const index = letterIndex(letter);
  if (index < 0 || index >= optionCount) return;
  if (!isNegated(source, start, end)) positive.add(index);
}

export function positiveOptionIndexes(options: string[], text: string): Set<number> {
  const haystack = normalizeExamText(text);
  const positive = new Set<number>();
  if (!haystack || !Array.isArray(options)) return positive;
  for (const [index, option] of options.entries()) {
    const needle = normalizeExamText(option);
    if (!needle) continue;
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?=$|[^\\p{L}\\p{N}])`, "gu");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(haystack))) {
      const start = match.index + match[1].length;
      const end = start + needle.length;
      if (!isNegated(haystack, start, end)) positive.add(index);
      if (match[0].length === 0) pattern.lastIndex++;
    }
  }
  return positive;
}

export function positiveOptionLetterIndexes(text: string, optionCount: number): Set<number> {
  const source = normalizeBase(text).replace(/\s+/g, " ").trim();
  const positive = new Set<number>();
  const count = Math.min(26, Math.max(0, Math.floor(optionCount)));
  if (!source || count === 0) return positive;

  const prefixPatterns = [
    /\b(?:option|choice|letter)\s*[:\-]?\s*([A-Za-z])\b/gi,
    /\b(?:answer|key)\s+is\s*[:\-]?\s*([A-Za-z])\b/gi,
    /\bcorrect\s+answer\s+is\s*[:\-]?\s*([A-Za-z])\b/gi,
  ];
  for (const pattern of prefixPatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source))) {
      const letter = match[1];
      const relative = match[0].lastIndexOf(letter);
      const start = match.index + relative;
      addLetterPositive(source, letter, start, start + 1, count, positive);
      if (match[0].length === 0) pattern.lastIndex++;
    }
  }

  const standalonePatterns = [
    /\b([A-F])\b(?=\s*(?:[).:]|\s+(?:is|are|was|were|matches|equals|means|represents|correct|incorrect|wrong)\b))/g,
    /[(\[]\s*([A-F])\s*[)\]]/g,
  ];
  for (const pattern of standalonePatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source))) {
      const letter = match[1];
      const relative = match[0].indexOf(letter);
      const start = match.index + relative;
      addLetterPositive(source, letter, start, start + 1, count, positive);
      if (match[0].length === 0) pattern.lastIndex++;
    }
  }
  return positive;
}

export function uniqueOptionIndex(options: string[], text: string): number | null {
  const positive = positiveOptionIndexes(options, text);
  return positive.size === 1 ? [...positive][0] : null;
}

export function explicitOptionIndex(options: string[], value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value);
  const text = normalizeExamText(raw);
  if (!text) return null;
  const exact = options.findIndex(option => normalizeExamText(option) === text);
  if (exact >= 0) return exact;
  const letter = /^(?:option\s+|choice\s+)?([a-f])(?:\s*[).:\-]\s*|$)/.exec(text);
  if (letter) {
    const index = letterIndex(letter[1]);
    if (index >= 0 && index < options.length) return index;
  }
  return uniqueOptionIndex(options, raw);
}

export function containsBoundaryPhrase(haystack: string, needle: string): boolean {
  const text = normalizeExamText(haystack);
  const phrase = stripWrappingQuotes(normalizeExamText(needle));
  if (!text || !phrase) return false;
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(phrase)}(?=$|[^\\p{L}\\p{N}])`, "u");
  return pattern.test(text);
}

export function optionContradiction(options: string[], keyIndex: number, text: string): number | null {
  const positives = new Set<number>([
    ...positiveOptionIndexes(options, text),
    ...positiveOptionLetterIndexes(text, options.length),
  ]);
  for (const index of positives) {
    if (index !== keyIndex) return index;
  }
  return null;
}

function checkSource(question: ExamQuestion, normalizedDocument: string): string | null {
  const normalizedSource = normalizeExamText(question.source ?? "");
  if (!normalizedSource) return "The question has no document source.";
  const source = stripWrappingQuotes(normalizedSource);
  if (!source) return "The question has no document source.";
  if (nonWhitespaceLength(source) < MIN_SOURCE_CHARACTERS) {
    return `The source is too short; it needs at least ${MIN_SOURCE_CHARACTERS} non-whitespace characters.`;
  }
  if (ELLIPSIS.test(source)) return "The source must be a verbatim quote, not an ellipsis.";
  if (PAGE_MARKER.test(source)) return "The source must not include page markers.";
  const prompt = stripWrappingQuotes(normalizeExamText(question.prompt ?? ""));
  if (prompt && source === prompt) return "The source repeats the question prompt instead of quoting the document.";
  if (!normalizedDocument) return "The source is not a verbatim quote from the document.";
  if (source !== normalizedSource && normalizedDocument.includes(normalizedSource)) return null;
  return normalizedDocument.includes(source) ? null : "The source is not a verbatim quote from the document.";
}

function checkQuestion(question: ExamQuestion, normalizedDocument: string): ExamQuestionCheck {
  if (!question || typeof question !== "object") return { ok: false, reason: "The question is not an object." };
  if (question.kind === "truefalse") {
    return { ok: false, reason: "True/false questions are not accepted from AI generation; use mcq or objective instead." };
  }
  if (!["mcq", "objective", "theory", "essay", "drawing"].includes(question.kind)) {
    return { ok: false, reason: "The question has an unknown kind." };
  }
  const sourceError = checkSource(question, normalizedDocument);
  if (sourceError) return { ok: false, reason: sourceError };

  if (question.kind === "mcq") {
    const options = Array.isArray(question.options) ? question.options.map(option => String(option ?? "")) : [];
    if (options.length < 2) return { ok: false, reason: "The multiple-choice question needs at least two options." };
    const keyIndex = question.correctIndex;
    if (typeof keyIndex !== "number" || !Number.isSafeInteger(keyIndex) || keyIndex < 0 || keyIndex >= options.length) {
      return { ok: false, reason: "The multiple-choice question has an invalid correctIndex." };
    }
    const positives = positiveOptionIndexes(options, question.source);
    if (positives.size === 0) return { ok: false, reason: "The source does not name the correct option." };
    if (positives.size > 1) return { ok: false, reason: "The source names more than one option." };
    const sourceIndex = [...positives][0];
    if (sourceIndex !== keyIndex) {
      return {
        ok: false,
        reason: `The source names a different option (${String.fromCharCode(65 + sourceIndex)}) than the key.`,
      };
    }
    const contradiction = optionContradiction(options, keyIndex, question.explanation ?? "");
    if (contradiction !== null) {
      return {
        ok: false,
        reason: `The explanation mentions another option (${String.fromCharCode(65 + contradiction)}).`,
      };
    }
    return { ok: true };
  }

  if (question.kind === "objective") {
    const answer = normalizeExamText(question.answer ?? "");
    if (!answer) return { ok: false, reason: "The objective question has no answer." };
    if (!containsBoundaryPhrase(question.source, question.answer ?? "")) {
      return { ok: false, reason: "The source does not state the answer." };
    }
  }
  return { ok: true };
}

function sectionCounts(questions: ExamQuestion[]): Record<string, number> {
  const counts: Record<string, number> = { objective: 0, theory: 0, practical: 0 };
  for (const question of questions) counts[question.section] = (counts[question.section] ?? 0) + 1;
  return counts;
}

function totalMarksFor(questions: ExamQuestion[]): number {
  return questions.reduce((sum, question) => sum + (Number.isFinite(question.marks) ? question.marks : 0), 0);
}

export function createExamValidator(documentText: string): ExamDocumentValidator {
  const normalizedDocument = normalizeExamText(documentText);

  const check = (question: ExamQuestion): ExamQuestionCheck => checkQuestion(question, normalizedDocument);

  const failures = (paper: ExamPaper): ExamQuestionFailure[] => {
    const questions = Array.isArray(paper?.questions) ? paper.questions : [];
    const list: ExamQuestionFailure[] = [];
    for (const [index, question] of questions.entries()) {
      const result = checkQuestion(question, normalizedDocument);
      if (!result.ok) {
        list.push({
          index,
          number: index + 1,
          id: question?.id ?? `question-${index + 1}`,
          reason: result.reason,
        });
      }
    }
    return list;
  };

  const filter = (paper: ExamPaper): ExamPaperFilterResult => {
    const questions = Array.isArray(paper?.questions) ? paper.questions : [];
    const paperFailures = failures(paper);
    if (paperFailures.length > 0) {
      const failed = new Set(paperFailures.map(failure => failure.index));
      const kept = questions.filter((_, index) => !failed.has(index));
      if (kept.length === 0) return { paper: null, failures: paperFailures };
      return {
        paper: {
          ...paper,
          questions: kept,
          totalMarks: totalMarksFor(kept),
          blueprint: sectionCounts(kept),
        },
        failures: paperFailures,
      };
    }
    return {
      paper: {
        ...paper,
        questions: [...questions],
        totalMarks: totalMarksFor(questions),
        blueprint: sectionCounts(questions),
      },
      failures: [],
    };
  };

  return { check, failures, filter };
}

export function validateExamQuestion(question: ExamQuestion, documentText: string): ExamQuestionCheck {
  return createExamValidator(documentText).check(question);
}

export function validateExamPaper(paper: ExamPaper, documentText: string): ExamQuestionFailure[] {
  return createExamValidator(documentText).failures(paper);
}
