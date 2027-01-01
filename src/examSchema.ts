import {
  applicableCriteria,
  applicableTotal,
  blueprints,
  blueprintKeyFor,
  criterionLabels,
  mcqRules,
  rubricCriteria,
  rubricIds,
  rubrics,
  sectionsForKind,
  allowedKindsFor,
} from "./examPatterns";
import {
  explicitOptionIndex,
  normalizeExamText,
  optionContradiction,
  uniqueOptionIndex,
} from "./examValidation";
import type {
  BloomLevel,
  BlueprintKey,
  RubricId,
  Section,
  TestMode,
  ExamType,
  QuestionKind,
} from "./examPatterns";

export type { TestMode, ExamType, QuestionKind, RubricId } from "./examPatterns";

export interface ExamQuestion {
  id: string;
  kind: QuestionKind;
  section: Section;
  prompt: string;
  page: number;
  source: string;
  marks: number;
  options?: string[];
  correctIndex?: number;
  correctBoolean?: boolean;
  answer?: string;
  hint?: string;
  explanation: string;
  criteria?: string[];
  rubricId?: RubricId;
  imageAnswer?: boolean;
  labelsRequired?: boolean;
  bloom?: BloomLevel;
}

export interface ExamPaper {
  id: string;
  mode: TestMode;
  examType: ExamType;
  title: string;
  instructions: string;
  questions: ExamQuestion[];
  totalMarks: number;
  blueprint: Record<string, number>;
  generatedAt: number;
  model: string;
  reviewNotes: string[];
}

export interface CriterionScore {
  id: string;
  label: string;
  marks: number;
  max: number;
  evidence: string;
}

export interface ScoreResult {
  questionId: string;
  rubricId: RubricId;
  criterionScores: CriterionScore[];
  total: number;
  max: number;
  confidence: "high" | "medium" | "low";
  needsReview: boolean;
  note: string;
}

type PaperResult = { ok: true; paper: ExamPaper } | { ok: false; error: string };
type ScoreParseResult = { ok: true; score: ScoreResult } | { ok: false; error: string };

const MODES: TestMode[] = ["quiz", "exam"];
const EXAM_TYPES: ExamType[] = ["basic", "standard"];
const KINDS: QuestionKind[] = ["mcq", "truefalse", "objective", "theory", "essay", "drawing"];
const BLOOMS: BloomLevel[] = ["remember", "understand", "apply", "analyse", "evaluate", "create"];
const SECTIONS: Section[] = ["objective", "theory", "practical"];
const TRANSCRIPT_SUFFIX = "\n[truncated]";
const DRAWING_GENERATION_RULE = "For a drawing question, set labelsRequired to true only when the learner must label the drawing, and state plainly whether labels are required; never list the required parts or components.";
export const EXAM_GENERATION_RULES = `If a prompt asks the learner to draw, sketch, construct, label a diagram, or produce a figure, the question must use kind "drawing" with imageAnswer true and a drawing rubric, never "mcq". ${DRAWING_GENERATION_RULE}`;

const DRAWING_TASK_START = /^\s*(?:draw|sketch|construct|illustrate|diagram|produce|make|create|plot|graph|design|label)\b/i;
const DRAWING_TASK_INLINE = /\b(?:draw|sketch|construct|illustrate)\s+(?:a|an|the|this|that)\b/i;
const LABELLED_DIAGRAM = /\b(?:labelled|labeled)\s+(?:diagram|drawing|sketch|figure)\b/i;
const LABEL_REQUEST = /\b(?:label|labels|labeled|labelled|labeling|labelling)\b/i;

export function isDrawingPrompt(prompt: string): boolean {
  const value = String(prompt ?? "").trim();
  return DRAWING_TASK_START.test(value) || DRAWING_TASK_INLINE.test(value) || LABELLED_DIAGRAM.test(value);
}

function reconcileDrawingPrompt(
  question: Omit<ExamQuestion, "id">,
  mode: TestMode,
  examType: ExamType,
): { question: Omit<ExamQuestion, "id">; note?: string; error?: string } {
  if (!isDrawingPrompt(question.prompt) || question.kind === "drawing") return { question };
  if (!allowedKindsFor(mode, examType).includes("drawing")) {
    return { question, error: `${blueprints[blueprintKeyFor(mode, examType)].label} cannot include drawing questions.` };
  }
  const { options, correctIndex, correctBoolean, answer, criteria, labelsRequired, ...rest } = question;
  void options;
  void correctIndex;
  void correctBoolean;
  void answer;
  void criteria;
  void labelsRequired;
  const labels = resolveLabelsRequired({ prompt: question.prompt, labelsRequired: undefined });
  return {
    question: {
      ...rest,
      kind: "drawing",
      section: "practical",
      marks: applicableTotal("drawing-general", labels),
      rubricId: "drawing-general",
      imageAnswer: true,
      labelsRequired: labels,
    },
    note: `Converted a drawing task from ${question.kind} to a drawing item.`,
  };
}

const LIMITS = {
  title: 120,
  instructions: 600,
  prompt: 900,
  source: 300,
  answer: 240,
  explanation: 1200,
  option: 300,
  criterion: 200,
  note: 600,
  evidence: 400,
  model: 100,
  questionId: 100,
};

export function isTestMode(value: unknown): value is TestMode {
  return typeof value === "string" && (MODES as string[]).includes(value);
}

export function isExamType(value: unknown): value is ExamType {
  return typeof value === "string" && (EXAM_TYPES as string[]).includes(value);
}

export function isExamQuestionKind(value: unknown): value is QuestionKind {
  return typeof value === "string" && (KINDS as string[]).includes(value);
}

function isRubricId(value: unknown): value is RubricId {
  return typeof value === "string" && (rubricIds() as string[]).includes(value);
}

function isDrawingRubricId(value: unknown): value is RubricId {
  return isRubricId(value) && value.startsWith("drawing-");
}

export function resolveLabelsRequired(question: Pick<ExamQuestion, "prompt" | "labelsRequired">): boolean {
  if (typeof question.labelsRequired === "boolean") return question.labelsRequired;
  return LABEL_REQUEST.test(question.prompt ?? "");
}

export function canonicalQuestionMarks(question: Pick<ExamQuestion, "kind" | "prompt" | "rubricId" | "labelsRequired">): number {
  if (question.kind === "theory") return 10;
  if (question.kind === "essay") return 50;
  if (question.kind === "drawing") {
    const rubricId = isDrawingRubricId(question.rubricId) ? question.rubricId : "drawing-general";
    return applicableTotal(rubricId, resolveLabelsRequired(question));
  }
  return 1;
}

export function canonicalizeExamQuestion(question: ExamQuestion): ExamQuestion {
  if (question.kind === "drawing") {
    const labelsRequired = resolveLabelsRequired(question);
    const rubricId = isDrawingRubricId(question.rubricId) ? question.rubricId : "drawing-general";
    return { ...question, rubricId, labelsRequired, marks: applicableTotal(rubricId, labelsRequired) };
  }
  if (question.kind === "theory" || question.kind === "essay") {
    const rubricId = question.kind === "essay" ? "coem" : "theory-short";
    return { ...question, rubricId, marks: question.kind === "essay" ? 50 : 10 };
  }
  return { ...question, marks: 1 };
}

export function canonicalizeExamPaper(paper: ExamPaper): ExamPaper {
  const questions = paper.questions.map(canonicalizeExamQuestion);
  const totalMarks = questions.reduce((sum, question) => sum + question.marks, 0);
  const unchanged = totalMarks === paper.totalMarks && questions.every((question, index) => (
    question.marks === paper.questions[index].marks
    && question.rubricId === paper.questions[index].rubricId
    && question.labelsRequired === paper.questions[index].labelsRequired
  ));
  return unchanged ? paper : { ...paper, questions, totalMarks };
}

function isBloomLevel(value: unknown): value is BloomLevel {
  return typeof value === "string" && (BLOOMS as string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail<T extends { ok: false; error: string }>(error: string): T {
  return { ok: false, error } as T;
}

function oneLine(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, limit);
}

function asText(value: unknown, limit: number): string | null {
  return oneLine(value, limit) || null;
}

function asPage(value: unknown, pageCount?: number): number | null {
  let page = value;
  if (typeof page === "string" && /^\d+$/.test(page.trim())) page = Number(page.trim());
  if (typeof page !== "number" || !Number.isSafeInteger(page)) return null;
  const count = Number.isSafeInteger(pageCount) && (pageCount as number) >= 1 ? (pageCount as number) : 1;
  return Math.min(count, Math.max(1, page));
}

function normalize(value: string): string {
  return normalizeExamText(value);
}

/**
 * Reconciles a model's ambiguous correctIndex with the option its explanation
 * or correctAnswer names. Previously stored papers also use this when marked.
 */
export function resolvedMcqCorrectIndex(
  question: Pick<ExamQuestion, "options" | "correctIndex" | "explanation" | "source">,
): number {
  const options = question.options ?? [];
  const supplied = question.correctIndex ?? -1;
  if (!options.length) return supplied;
  const stated = uniqueOptionIndex(options, question.explanation)
    ?? uniqueOptionIndex(options, question.source);
  return stated ?? supplied;
}

function trueFalseFromBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true") return true;
    if (text === "false") return false;
  }
  return null;
}

function trueFalseFromIndex(value: unknown): boolean | null {
  const index = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (index === 0) return true;
  if (index === 1) return false;
  return null;
}

function extractObject(raw: unknown): Record<string, unknown> | null {
  if (isRecord(raw)) return raw;
  if (typeof raw !== "string") return null;
  for (let start = 0; start < raw.length; start++) {
    if (raw[start] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < raw.length; index++) {
      const char = raw[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "{") depth++;
      else if (char === "}") {
        depth--;
        if (depth !== 0) continue;
        try {
          const candidate = raw.slice(start, index + 1)
            .replace(/\]\s*"([A-Za-z_]\w*)"/g, '], "$1"')
            .replace(/}\s*"([A-Za-z_]\w*)"/g, '}, "$1"');
          const parsed: unknown = JSON.parse(candidate);
          if (isRecord(parsed)) return parsed;
        } catch {}
        break;
      }
    }
  }
  return null;
}

export function questionCountForExam(mode: TestMode, count: number): number {
  const blueprint = mode === "quiz" ? blueprints.quiz : blueprints.standard;
  if (!Number.isSafeInteger(count)) return 5;
  return Math.min(blueprint.maxQuestions, Math.max(blueprint.minQuestions, count));
}

function defaultCount(mode: TestMode, examType: ExamType): number {
  return mode === "quiz" ? 5 : examType === "basic" ? 10 : 10;
}

function sectionCounts(questions: ExamQuestion[]): Record<string, number> {
  const counts: Record<string, number> = { objective: 0, theory: 0, practical: 0 };
  for (const question of questions) counts[question.section] = (counts[question.section] ?? 0) + 1;
  return counts;
}

function blueprintNote(value: unknown, counts: Record<string, number>): string | null {
  if (value === undefined) return null;
  if (!isRecord(value)) return "Ignored a blueprint that was not an object; section counts come from the questions.";
  const mismatch = SECTIONS.some(section => value[section] !== undefined && value[section] !== counts[section]);
  return mismatch ? "Ignored the model's blueprint because it does not match the questions; section counts come from the questions." : null;
}

export function evaluateBlueprint(paper: {
  mode: TestMode;
  examType: ExamType;
  questions: ExamQuestion[];
  blueprint?: Record<string, number>;
  totalMarks?: number;
}, options?: { allowAnyCount?: boolean }): { ok: boolean; error?: string } {
  if (!isTestMode(paper?.mode) || !isExamType(paper?.examType)) return { ok: false, error: "Unknown test mode or exam type." };
  const key: BlueprintKey = blueprintKeyFor(paper.mode, paper.examType);
  const blueprint = blueprints[key];
  const questions = Array.isArray(paper.questions) ? paper.questions : [];
  if (!options?.allowAnyCount && (questions.length < blueprint.minQuestions || questions.length > blueprint.maxQuestions)) {
    return { ok: false, error: `${blueprint.label} needs ${blueprint.minQuestions}–${blueprint.maxQuestions} questions.` };
  }
  const counts = sectionCounts(questions);
  if (key !== "standard" && (counts.theory > 0 || counts.practical > 0)) {
    return { ok: false, error: "Quiz and entrance papers must use objective questions only." };
  }
  if (key === "standard" && (counts.objective === 0 || counts.theory === 0)) {
    return { ok: false, error: "A standard paper must blend objective and theory questions." };
  }
  if (paper.blueprint !== undefined) {
    if (!isRecord(paper.blueprint)) return { ok: false, error: "The paper blueprint must be an object." };
    const blueprint = paper.blueprint;
    const declared = SECTIONS.filter(section => blueprint[section] !== undefined);
    for (const section of declared) {
      const value = blueprint[section];
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value !== counts[section]) {
        return { ok: false, error: `The blueprint count for ${section} does not match the questions.` };
      }
    }
    if (declared.length === SECTIONS.length && declared.reduce((sum, section) => sum + Number(blueprint[section]), 0) !== questions.length) {
      return { ok: false, error: "The blueprint counts do not add up to the question total." };
    }
  }
  if (typeof paper.totalMarks === "number" && paper.totalMarks !== questions.reduce((sum, question) => sum + question.marks, 0)) {
    return { ok: false, error: "The paper total marks do not match the questions." };
  }
  return { ok: true };
}

export function rubricFor(id: RubricId, labelsRequired = true): { id: RubricId; label: string; total: number; criteria: ReturnType<typeof rubricCriteria>; weights: Record<string, number>; guidance: string[] } {
  if (!isRubricId(id)) throw new Error(`Unknown rubric: ${String(id)}`);
  const rubric = rubrics[id];
  const criteria = applicableCriteria(id, labelsRequired);
  return {
    id,
    label: rubric.label,
    total: criteria.reduce((sum, criterion) => sum + criterion.max, 0),
    criteria,
    weights: Object.fromEntries(criteria.map(criterion => [criterion.id, criterion.max])),
    guidance: [...rubric.guidance],
  };
}

interface QuestionParse {
  ok: true;
  question: Omit<ExamQuestion, "id">;
  warnings: string[];
}

function parseQuestion(raw: unknown, index: number, pageCount?: number): QuestionParse | { ok: false; error: string } {
  const label = `Question ${index + 1}`;
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(`${label}: ${message}`.slice(0, LIMITS.note));
  if (!isRecord(raw)) return fail(`${label} is not an object.`);
  if (!isExamQuestionKind(raw.kind)) return fail(`${label} has an unknown question kind.`);
  const kind = raw.kind;
  const section = sectionsForKind(kind);
  if (raw.section !== undefined && raw.section !== section) return fail(`${label} has a section that does not match its kind.`);
  const prompt = asText(raw.prompt, LIMITS.prompt);
  if (prompt === null) return fail(`${label} has no prompt.`);
  const source = asText(raw.source, LIMITS.source);
  if (source === null) return fail(`${label} has no source.`);
  const page = asPage(raw.page, pageCount);
  if (page === null) return fail(`${label} has an invalid page number.`);
  const explanation = asText(raw.explanation, LIMITS.explanation)
    ?? asText(raw.answer, LIMITS.explanation)
    ?? asText(raw.definition, LIMITS.explanation)
    ?? asText(raw.source, LIMITS.explanation)
    ?? prompt;
  const hint = asText(raw.hint ?? raw.clue, LIMITS.source);
  const question: Omit<ExamQuestion, "id"> = { kind, section, prompt, page, source, marks: 1, explanation, ...(hint ? { hint } : {}) };

  if (raw.bloom !== undefined) {
    const bloom = typeof raw.bloom === "string" ? raw.bloom.trim().toLowerCase() : "";
    if (isBloomLevel(bloom)) question.bloom = bloom;
    else warn(`ignored an unknown Bloom level (${String(raw.bloom).slice(0, 40)}).`);
  }

  if (kind === "mcq") {
    const options = raw.options;
    if (!Array.isArray(options) || options.length < 2 || options.length > 6) {
      return fail(`${label} needs 2–6 options.`);
    }
    const cleaned: string[] = [];
    for (const value of options) {
      const option = asText(value, LIMITS.option);
      if (option === null) return fail(`${label} has an empty option.`);
      const phrase = mcqRules.bannedPhrases.find(item => normalize(option).includes(item));
      if (phrase) warn(`uses a banned option phrase ("${phrase}"); review the key.`);
      if (cleaned.some(prior => normalize(prior) === normalize(option))) return fail(`${label} repeats an option.`);
      cleaned.push(option);
    }
    const supplied = raw.correctIndex;
    const index = typeof supplied === "string" && /^\d+$/.test(supplied.trim()) ? Number(supplied.trim()) : supplied;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
      return fail(`${label} has an invalid correctIndex.`);
    }
    const zeroBased = index === cleaned.length && index > 0 ? index - 1 : index;
    if (zeroBased < 0 || zeroBased >= cleaned.length) return fail(`${label} has an invalid correctIndex.`);
    const explicit: { field: string; index: number }[] = [];
    for (const field of ["correctAnswer", "answer", "key"] as const) {
      if (raw[field] === undefined) continue;
      const mapped = explicitOptionIndex(cleaned, raw[field]);
      if (mapped === null) {
        return fail(`${label} has a ${field} that does not match exactly one option.`);
      }
      explicit.push({ field, index: mapped });
    }
    const conflicting = explicit.filter(entry => entry.index !== zeroBased);
    let keyIndex = zeroBased;
    if (conflicting.length > 0) {
      const stated = [uniqueOptionIndex(cleaned, source), uniqueOptionIndex(cleaned, explanation)]
        .filter((value): value is number => value !== null);
      const unanimous = explicit.every(entry => entry.index === conflicting[0].index);
      const explicitIndex = unanimous ? conflicting[0].index : null;
      const keySupported = stated.includes(zeroBased);
      const explicitSupported = explicitIndex !== null && stated.includes(explicitIndex);
      if (explicitIndex !== null && (explicitSupported || !keySupported)) keyIndex = explicitIndex;
      const fields = [...new Set(conflicting.map(entry => entry.field))].join("/");
      if (keyIndex !== zeroBased) {
        warn(`answer key did not match ${fields}; used option ${String.fromCharCode(65 + keyIndex)} (${cleaned[keyIndex]}).`);
      } else {
        warn(`ignored ${fields} that disagreed with the supported answer key; kept option ${String.fromCharCode(65 + keyIndex)} (${cleaned[keyIndex]}).`);
      }
    }
    const contradiction = optionContradiction(cleaned, keyIndex, explanation);
    if (contradiction !== null) {
      return fail(`${label} explanation names another option (${String.fromCharCode(65 + contradiction)}) instead of the answer key.`);
    }
    question.options = cleaned;
    question.correctIndex = keyIndex;
  } else if (kind === "truefalse") {
    let key: boolean | null = null;
    if (raw.correctBoolean !== undefined) {
      key = trueFalseFromBoolean(raw.correctBoolean);
      if (key === null) return fail(`${label} has an invalid boolean key.`);
    } else if (raw.answer !== undefined) key = trueFalseFromBoolean(raw.answer);
    else if (raw.correctIndex !== undefined) key = trueFalseFromIndex(raw.correctIndex);
    if (key === null) return fail(`${label} has no boolean key.`);
    question.correctBoolean = key;
  } else if (kind === "objective") {
    const answer = asText(raw.answer, LIMITS.answer)
      ?? asText(raw.correctAnswer, LIMITS.answer)
      ?? asText(raw.key, LIMITS.answer)
      ?? asText(raw.explanation, LIMITS.answer);
    if (answer === null) return fail(`${label} has no answer.`);
    question.answer = answer;
  } else if (kind === "theory" || kind === "essay") {
    const supplied = Array.isArray(raw.criteria) ? raw.criteria
      : kind === "essay" ? ["Content", "Organisation", "Expression", "Mechanical accuracy"]
        : ["Understanding", "Explanation", "Application"];
    if (!Array.isArray(supplied) || supplied.length === 0 || supplied.length > 6) return fail(`${label} needs a short criteria list.`);
    const criteria: string[] = [];
    for (const value of supplied) {
      const criterion = asText(value, LIMITS.criterion);
      if (criterion === null) return fail(`${label} has an empty criterion.`);
      if (criteria.some(prior => normalize(prior) === normalize(criterion))) return fail(`${label} repeats a criterion.`);
      criteria.push(criterion);
    }
    question.criteria = criteria;
    const rubricId = kind === "essay" ? "coem" : "theory-short";
    if (raw.rubricId !== undefined) {
      if (!isRubricId(raw.rubricId)) return fail(`${label} has an unknown rubric.`);
      if (raw.rubricId !== rubricId) warn(`used the ${rubricId} rubric for a ${kind} question.`);
    }
    question.rubricId = rubricId;
    if (raw.imageAnswer !== undefined) {
      if (typeof raw.imageAnswer !== "boolean") return fail(`${label} has an invalid imageAnswer flag.`);
      question.imageAnswer = raw.imageAnswer;
    }
  } else {
    const rubricId = raw.rubricId;
    if (!isDrawingRubricId(rubricId)) return fail(`${label} needs a drawing rubric.`);
    if (raw.imageAnswer !== true) return fail(`${label} must accept an image answer.`);
    if (raw.labelsRequired !== undefined && typeof raw.labelsRequired !== "boolean") {
      return fail(`${label} has an invalid labelsRequired flag.`);
    }
    question.rubricId = rubricId;
    question.imageAnswer = true;
    question.labelsRequired = resolveLabelsRequired({ prompt, labelsRequired: raw.labelsRequired as boolean | undefined });
  }
  question.marks = canonicalQuestionMarks(question);
  return { ok: true, question, warnings };
}

function answerKey(question: Omit<ExamQuestion, "id">): string {
  if (question.kind === "mcq") return normalize(question.options?.[resolvedMcqCorrectIndex(question)] ?? "");
  if (question.kind === "truefalse") return "";
  return normalize(question.answer ?? (question.kind === "drawing" ? `${question.prompt}:${question.source}` : question.explanation));
}

export function parsePartialExamPaper(
  raw: string,
  expected: { mode: TestMode; examType: ExamType; count?: number; pageCount?: number },
): ExamPaper | null {
  if (!isTestMode(expected.mode) || !isExamType(expected.examType)) return null;
  const key = blueprintKeyFor(expected.mode, expected.examType);
  const count = questionCountForExam(expected.mode, Number.isSafeInteger(expected.count)
    ? expected.count as number
    : defaultCount(expected.mode, expected.examType));
  const questionsKey = raw.indexOf('"questions"');
  const arrayStart = raw.indexOf("[", questionsKey < 0 ? 0 : questionsKey);
  if (arrayStart < 0) return null;
  const questions: ExamQuestion[] = [];
  const prompts = new Set<string>();
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objectStart = -1;
  let rawIndex = 0;
  for (let index = arrayStart + 1; index < raw.length; index += 1) {
    const character = raw[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') { inString = true; continue; }
    if (character === "{") {
      if (depth === 0) objectStart = index;
      depth += 1;
      continue;
    }
    if (character !== "}" || depth === 0) continue;
    depth -= 1;
    if (depth !== 0 || objectStart < 0) continue;
    const currentRawIndex = rawIndex;
    rawIndex += 1;
    if (currentRawIndex >= count) break;
    try {
      const parsed = parseQuestion(JSON.parse(raw.slice(objectStart, index + 1)), currentRawIndex, expected.pageCount);
      if (!parsed.ok) continue;
      const reconciled = reconcileDrawingPrompt(parsed.question, expected.mode, expected.examType);
      if (!reconciled.question || reconciled.error) continue;
      if (!allowedKindsFor(expected.mode, expected.examType).includes(reconciled.question.kind)) continue;
      const prompt = normalize(reconciled.question.prompt);
      if (!prompts.has(prompt)) {
        prompts.add(prompt);
        questions.push({ id: `question-${currentRawIndex + 1}`, ...reconciled.question });
      }
    } catch {}
    objectStart = -1;
  }
  if (!questions.length) return null;
  const kept = questions.slice(0, count);
  const titleMatch = /"title"\s*:\s*("(?:\\.|[^"\\])*")/.exec(raw);
  let title = blueprints[key].label;
  if (titleMatch) {
    try {
      const value: unknown = JSON.parse(titleMatch[1]);
      if (typeof value === "string" && value.trim()) title = value;
    } catch {}
  }
  const instructions = key === "standard"
    ? "Answer all questions. Objective items carry one mark; written and drawing items show their marks. Cite the page you used."
    : "Answer all questions. Each item carries one mark. Cite the page you used.";
  return {
    id: "paper-streaming",
    mode: expected.mode,
    examType: expected.examType,
    title,
    instructions,
    questions: kept,
    totalMarks: kept.reduce((sum, question) => sum + question.marks, 0),
    blueprint: sectionCounts(kept),
    generatedAt: Date.now(),
    model: "",
    reviewNotes: ["Paper is still generating."],
  };
}

export function parseExamRepairQuestions(
  raw: unknown,
  original: ExamPaper,
  failures: { index: number }[],
  expected: { mode: TestMode; examType: ExamType; pageCount?: number },
): { ok: true; questions: ExamQuestion[] } | { ok: false; error: string } {
  if (!original || !Array.isArray(original.questions) || !failures.length) {
    return fail("The repair request has no failed questions.");
  }
  if (!isTestMode(expected.mode) || !isExamType(expected.examType)) return fail("Unknown test mode or exam type.");
  const object = extractObject(raw);
  if (object === null) return fail("The repair response did not contain a JSON object.");
  const supplied = object.questions;
  if (!Array.isArray(supplied)) return fail("The repair response did not contain replacement questions.");
  if (supplied.length !== failures.length) {
    return fail(`Expected ${failures.length} replacement question${failures.length === 1 ? "" : "s"}, got ${supplied.length}.`);
  }
  const allowed = allowedKindsFor(expected.mode, expected.examType);
  const questions: ExamQuestion[] = [];
  for (const [position, failure] of failures.entries()) {
    const originalQuestion = original.questions[failure.index];
    if (!originalQuestion) return fail("The repair request referenced a missing question.");
    const rawQuestion = supplied[position];
    const withMarks = isRecord(rawQuestion) && rawQuestion.marks === undefined
      ? { ...rawQuestion, marks: originalQuestion.marks }
      : rawQuestion;
    const parsed = parseQuestion(withMarks, failure.index, expected.pageCount);
    if (!parsed.ok) return fail(parsed.error);
    const reconciled = reconcileDrawingPrompt(parsed.question, expected.mode, expected.examType);
    if (reconciled.error || !reconciled.question) {
      return fail(reconciled.error ?? "A replacement question could not be used.");
    }
    if (!allowed.includes(reconciled.question.kind)) {
      return fail(`${blueprints[blueprintKeyFor(expected.mode, expected.examType)].label} cannot include ${reconciled.question.kind} questions.`);
    }
    questions.push({ id: originalQuestion.id, ...reconciled.question });
  }
  return { ok: true, questions };
}

export function parseExamPaper(
  raw: unknown,
  expected: { mode: TestMode; examType: ExamType; count?: number; pageCount?: number },
): PaperResult {
  if (!expected || !isTestMode(expected.mode) || !isExamType(expected.examType)) return fail("Unknown test mode or exam type.");
  const object = extractObject(raw);
  if (object === null) return fail("The response did not contain a JSON object.");
  if (object.mode !== undefined && object.mode !== expected.mode) return fail(`Expected ${expected.mode} mode, got ${String(object.mode)}.`);
  if (object.examType !== undefined && object.examType !== expected.examType) return fail(`Expected ${expected.examType} exam type, got ${String(object.examType)}.`);
  const { mode, examType } = expected;
  const key: BlueprintKey = blueprintKeyFor(mode, examType);
  const blueprint = blueprints[key];
  let count = questionCountForExam(mode, Number.isSafeInteger(expected.count) ? expected.count as number : defaultCount(mode, examType));
  if (key === "entrance-basic") count = Math.min(blueprint.maxQuestions, Math.max(blueprint.minQuestions, count));
  if (!Array.isArray(object.questions) || object.questions.length === 0) return fail("No questions in the response.");
  const reviewNotes: string[] = [];
  const supplied = object.questions as unknown[];
  if (supplied.length > count) reviewNotes.push(`The response had ${supplied.length} questions; kept the first ${count}.`.slice(0, LIMITS.note));

  const questions: ExamQuestion[] = [];
  const prompts = new Set<string>();
  const keys = new Set<string>();
  for (const [index, rawQuestion] of supplied.slice(0, count).entries()) {
    const parsed = parseQuestion(rawQuestion, index, expected.pageCount);
    if (!parsed.ok) return fail(parsed.error);
    reviewNotes.push(...parsed.warnings);
    const reconciled = reconcileDrawingPrompt(parsed.question, mode, examType);
    if (reconciled.error) return fail(reconciled.error);
    if (reconciled.note) reviewNotes.push(`Question ${index + 1}: ${reconciled.note}`.slice(0, LIMITS.note));
    const prompt = normalize(reconciled.question.prompt);
    if (prompts.has(prompt)) reviewNotes.push(`Question ${index + 1} repeats an earlier prompt.`.slice(0, LIMITS.note));
    const keyText = answerKey(reconciled.question);
    if (keyText && keys.has(keyText)) reviewNotes.push(`Question ${index + 1} repeats an earlier answer.`.slice(0, LIMITS.note));
    prompts.add(prompt);
    if (keyText) keys.add(keyText);
    questions.push({ id: `question-${index + 1}`, ...reconciled.question });
  }
  if (questions.length === 0) return fail("No questions in the response.");

  const allowed = allowedKindsFor(mode, examType);
  const banned = questions.find(question => !allowed.includes(question.kind));
  if (banned) return fail(`${blueprint.label} cannot include ${banned.kind} questions.`);
  const counts = sectionCounts(questions);
  const note = blueprintNote(object.blueprint, counts);
  if (note) reviewNotes.push(note.slice(0, LIMITS.note));
  const totalMarks = questions.reduce((sum, question) => sum + question.marks, 0);
  const evaluation = evaluateBlueprint({ mode, examType, questions, totalMarks }, { allowAnyCount: true });
  if (!evaluation.ok) return fail(evaluation.error ?? "The paper does not match its blueprint.");

  const title = asText(object.title, LIMITS.title) ?? blueprint.label;
  const instructions = asText(object.instructions, LIMITS.instructions) ?? (key === "standard"
    ? "Answer all questions. Objective items carry one mark; written and drawing items show their marks. Cite the page you used."
    : "Answer all questions. Each item carries one mark. Cite the page you used.");
  const paper: ExamPaper = {
    id: `paper-${Date.now().toString(36)}`,
    mode,
    examType,
    title,
    instructions,
    questions,
    totalMarks,
    blueprint: counts,
    generatedAt: Date.now(),
    model: asText(object.model, LIMITS.model) ?? "",
    reviewNotes,
  };
  return { ok: true, paper };
}

function numericField(source: Record<string, unknown>, names: string[]): number | undefined {
  for (const name of names) {
    const value = source[name];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function textField(source: Record<string, unknown>, names: string[], limit: number): string {
  for (const name of names) {
    const text = asText(source[name], limit);
    if (text !== null) return text;
  }
  return "";
}

export function parseExamScore(
  raw: unknown,
  expected: { questionId: string; rubricId: RubricId; labelsRequired?: boolean },
): ScoreParseResult {
  if (!expected || typeof expected.questionId !== "string" || !expected.questionId.trim() || !isRubricId(expected.rubricId)) {
    return fail("Unknown scoring request.");
  }
  const object = extractObject(raw);
  if (object === null) return fail("The response did not contain a JSON object.");
  if (object.questionId !== undefined && object.questionId !== expected.questionId) return fail("The score is for a different question.");
  if (object.rubricId !== undefined && object.rubricId !== expected.rubricId) return fail("The score uses a different rubric.");
  const values = object.criteria ?? object.criterionScores;
  if (!Array.isArray(values) || values.length === 0) return fail("No criterion scores in the response.");
  const rubric = rubricFor(expected.rubricId, expected.labelsRequired ?? true);
  const criterionScores: CriterionScore[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!isRecord(value)) return fail("A criterion score is not an object.");
    const suppliedId = textField(value, ["id", "criterion", "label"], LIMITS.questionId);
    const reference = rubric.criteria.find(criterion => criterion.id === suppliedId || normalize(criterion.label) === normalize(suppliedId ?? ""));
    if (!reference) {
      const excluded = rubricCriteria(expected.rubricId).find(criterion => criterion.id === suppliedId || normalize(criterion.label) === normalize(suppliedId ?? ""));
      if (excluded?.labelOnly) return fail(`Criterion ${excluded.id} does not apply when labels are not required.`);
      return fail(`Criterion ${suppliedId ?? "?"} is not part of the ${expected.rubricId} rubric.`);
    }
    const id = reference.id;
    if (seen.has(normalize(id))) return fail("A criterion is scored twice.");
    seen.add(normalize(id));
    const label = textField(value, ["label", "criterion"], LIMITS.criterion) || reference.label || criterionLabels[id] || id;
    const declared = value.max !== undefined ? value.max : value.maximum !== undefined ? value.maximum : value.outOf;
    if (declared !== undefined && declared !== reference.max) return fail(`Criterion ${id} has an incorrect maximum.`);
    const max = reference.max;
    const marks = numericField(value, ["marks", "score", "awarded", "points"]);
    if (typeof marks !== "number" || !Number.isFinite(marks) || marks < 0 || marks > max) return fail(`Criterion ${id} has invalid marks.`);
    const evidence = textField(value, ["evidence", "quote", "comment"], LIMITS.evidence);
    criterionScores.push({ id, label, marks, max, evidence });
  }
  const total = criterionScores.reduce((sum, criterion) => sum + criterion.marks, 0);
  const max = criterionScores.reduce((sum, criterion) => sum + criterion.max, 0);
  if (typeof object.total === "number" && Math.abs(object.total - total) > 0.5) return fail("The total does not match the criterion marks.");
  const missing = rubric.criteria.filter(criterion => !seen.has(normalize(criterion.id))).map(criterion => criterion.id);
  if (missing.length > 0) return fail(`Missing criterion scores: ${missing.join(", ")}.`);
  const confidence = object.confidence === "high" || object.confidence === "medium" || object.confidence === "low" ? object.confidence : "medium";
  const inferredReview = confidence === "low" || criterionScores.some(criterion => !criterion.evidence);
  const needsReview = inferredReview || object.needsReview === true;
  const note = textField(object, ["note", "improvementNote", "improvement", "feedback"], LIMITS.note);
  return { ok: true, score: {
    questionId: expected.questionId,
    rubricId: expected.rubricId,
    criterionScores,
    total,
    max,
    confidence,
    needsReview,
    note,
  } };
}

export function examPaperTranscript(paper: ExamPaper, maxChars = 4000): string {
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 4000;
  if (limit === 0) return "";
  const title = oneLine(paper?.title, LIMITS.title) || "Test paper";
  const lines = [`[Test paper: ${title} (${paper?.mode ?? "quiz"}/${paper?.examType ?? "standard"})]`];
  lines.push(oneLine(paper?.instructions, LIMITS.instructions));
  for (const [index, question] of (Array.isArray(paper?.questions) ? paper.questions : []).entries()) {
    lines.push(`${index + 1}. [${question.kind}/${question.section}, ${question.marks} mark${question.marks === 1 ? "" : "s"}] ${oneLine(question.prompt, LIMITS.prompt)} ... (p. ${question.page})`);
    const keyIndex = question.kind === "mcq" ? resolvedMcqCorrectIndex(question) : -1;
    const key = question.kind === "mcq"
      ? `option ${keyIndex + 1}${question.options?.[keyIndex] ? ` — ${oneLine(question.options[keyIndex], LIMITS.option)}` : ""}`
      : question.kind === "truefalse" ? String(question.correctBoolean)
        : question.kind === "objective" ? oneLine(question.answer, LIMITS.answer)
          : question.rubricId ?? "";
    lines.push(`   Key: ${key}`);
    lines.push(`   Source: ${oneLine(question.source, LIMITS.source)} — ${oneLine(question.explanation, LIMITS.explanation)}`);
  }
  const body = lines.join("\n");
  if (body.length <= limit) return body;
  return body.slice(0, Math.max(0, limit - TRANSCRIPT_SUFFIX.length)) + TRANSCRIPT_SUFFIX.slice(0, limit);
}
