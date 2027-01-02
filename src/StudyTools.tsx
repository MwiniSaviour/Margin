import { useEffect, useMemo, useRef, useState } from "react";
import { accrueActiveTime, createActiveTimer, markActiveTime } from "./activeTime";
import { documentText } from "./documentText";
import type { PDFDocumentProxy } from "./pdf";
import { Icon } from "./icons";
import { DrawingPad } from "./DrawingPad";
import { playAlert, primeAudio } from "./sounds";
import { Modal } from "./Dialogs";
import { InlineTestHelp, type InlineTestHelpRequest } from "./InlineTestHelp";
import { TestAchievementCard } from "./TestAchievementCard";
import { createPortal } from "react-dom";
import {
  blueprintKeyFor,
  blueprints,
  criterionLabels,
} from "./examPatterns";
import type { RubricId } from "./examPatterns";
import {
  MAX_SCORE_REQUESTS,
  normalizeScoreFailureCode,
  planInitialScoreAttempt,
  planNextScoreAttempt,
  type ScoreFailure,
  type ScoreFailureCode,
  type ScoreImageSupport,
  type ScorePlanState,
  type ScoreRoute,
} from "./scoreRouting";
import {
  canonicalizeExamPaper,
  canonicalizeExamQuestion,
  examPaperTranscript,
  questionCountForExam,
  resolvedMcqCorrectIndex,
  resolveLabelsRequired,
  rubricFor,
  type CriterionScore,
  type ExamPaper,
  type ExamQuestion,
  type ExamType,
  type ScoreResult,
  type TestMode,
} from "./examSchema";
import {
  appendQuizAttempt,
  attemptSeriesKey,
  buildFlashcards,
  buildSectionSummary,
  buildSummarySections,
  emptyDocumentStudy,
  ensureSummaryWindows,
  getDocumentStudy,
  getStudyActivities,
  normalizeTestAttempt,
  preserveReferenceDiagrams,
  recordStudyActivity,
  saveReferenceDiagram,
  studyInsights,
  updateDocumentStudy,
  type ActiveTestSession,
  type DocumentStudy,
  type PendingMark,
  type PendingMarkError,
  type StudyInsights,
  type StudyQuestion,
  type SummarySection,
  type TestAnswerValue,
  type TestAttempt,
  withReferenceDiagram,
} from "./study";
import {
  referenceDiagramRoute,
  validateReferenceDiagram,
  type ReferenceDiagram,
  type ReferenceDiagramFailureReason,
  type ReferenceDiagramOutcome,
} from "./referenceDiagram";

type StudyTab = "quiz" | "flashcards" | "summary";

export const MIN_START_QUESTIONS = 3;

export interface TestGenerationRequest {
  mode: TestMode;
  examType: ExamType;
  count: number;
  pages?: number[] | null;
}

export type TestScoreOutcome = { ok: true; score: ScoreResult } | { ok: false; error: string; code?: ScoreFailureCode; repairDetail?: string };

export interface TestScoreRequest {
  question: ExamQuestion;
  answer: TestAnswerValue;
  image?: string;
  route?: ScoreRoute;
  repair?: { detail?: string };
  signal?: AbortSignal;
}

export interface TestReferenceDiagramRequest {
  question: ExamQuestion;
  route: ScoreRoute;
  signal?: AbortSignal;
}

type ScoreJobState = "queued" | "marking" | "marked" | "failed";

interface ScoreJob {
  index: number;
  attemptId?: string;
  question: ExamQuestion;
  answer: TestAnswerValue;
  image?: string;
  state: ScoreJobState;
  result?: ScoreResult;
  error?: string;
  code?: ScoreFailureCode;
  controller?: AbortController;
  automaticRequests: number;
  repaired: boolean;
  usedRouteIds: string[];
  rejectedRouteIds: string[];
  passRejectedRouteIds: string[];
  next: "auto" | "manual";
  lastError?: PendingMarkError;
  repairDetail?: string;
  priority: number;
}

function cloneTestAnswer(answer: TestAnswerValue): TestAnswerValue {
  return answer && typeof answer === "object" && "dataUrl" in answer ? { ...answer } : answer;
}

function sameTestAnswer(left: TestAnswerValue, right: TestAnswerValue): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (!("dataUrl" in left) || !("dataUrl" in right)) return false;
  return left.dataUrl === right.dataUrl && (left.text ?? "") === (right.text ?? "");
}

function scoringError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return "The answer could not be marked. Try again.";
}

function failureFromError(error: unknown, rawCode?: unknown): PendingMarkError {
  const code = normalizeScoreFailureCode(rawCode);
  return { message: scoringError(error), ...(code ? { code } : {}) };
}

function failureFromOutcome(outcome: TestScoreOutcome): PendingMarkError {
  if (outcome.ok) return { message: "The answer could not be marked. Try again.", code: "unreadable" };
  return failureFromError(outcome.error, outcome.code);
}

const CANCELLED_MARKING: PendingMarkError = { message: "Marking was cancelled.", code: "cancelled" };

function recomputeTestAttempt(attempt: TestAttempt, pending: PendingMark[] | undefined): TestAttempt {
  const results = new Map(attempt.scoreResults.map(result => [result.questionId, result]));
  const sectionScores: Record<string, { correct: number; total: number }> = {};
  let correct = 0;
  let imageScoringCount = 0;
  for (const [index, question] of attempt.questions.entries()) {
    const given = attempt.answers[index] ?? null;
    let earned = 0;
    const examQuestion = isExamQuestion(question);
    if (examQuestion && !isObjectiveQuestion(question)) {
      const result = results.get(question.id);
      if (result) {
        earned = result.total;
        const hasImage = !!given && typeof given === "object" && "dataUrl" in given && acceptsImageAnswer(question, attempt.mode, attempt.examType);
        if (hasImage && !result.needsReview) imageScoringCount++;
      }
    } else if (scoreObjective(question, given)) {
      earned = markOf(question);
    }
    correct += earned;
    const section = examQuestion ? question.section : "objective";
    const entry = sectionScores[section] ?? { correct: 0, total: 0 };
    entry.total += markOf(question);
    if (earned > 0) entry.correct += earned;
    sectionScores[section] = entry;
  }
  const { marking: _oldMarking, ...base } = attempt;
  return {
    ...base,
    correct,
    total: attempt.questions.reduce((sum, question) => sum + markOf(question), 0),
    criterionScores: attempt.scoreResults.flatMap(result => result.criterionScores),
    modelAssisted: attempt.scoreResults.length > 0,
    imageScoringCount,
    sectionScores,
    ...(pending?.length ? { marking: { pending } } : {}),
  };
}

type DiagramJobState = "waiting" | "generating";

interface DiagramJob {
  key: string;
  attemptId: string;
  questionId: string;
  question: ExamQuestion;
  state: DiagramJobState;
  controller?: AbortController;
}

function diagramKeyFor(attemptId: string, questionId: string): string {
  return `${attemptId}:${questionId}`;
}

interface ReferenceDiagramSectionProps {
  question: ExamQuestion;
  job?: DiagramJob;
  entry?: ReferenceDiagram;
  regenerationFailure: boolean;
  unavailable: boolean;
  referenceDiagramReady: boolean;
  hasRoute: boolean;
  onGenerate: () => void;
  onOpenModels?: () => void;
}

function ReferenceDiagramSection({
  question, job, entry, regenerationFailure, unavailable, referenceDiagramReady, hasRoute, onGenerate, onOpenModels,
}: ReferenceDiagramSectionProps) {
  const validation = entry?.status === "ready"
    ? validateReferenceDiagram(entry.svg, { labelsRequired: resolveLabelsRequired(question) })
    : null;
  const svg = validation?.ok ? validation.svg : "";
  const [imageUrl, setImageUrl] = useState("");

  useEffect(() => {
    if (!svg || typeof URL.createObjectURL !== "function") {
      setImageUrl("");
      return;
    }
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [svg]);

  const openModels = onOpenModels ? (
    <button type="button" className="link small" onClick={onOpenModels}>Open Models</button>
  ) : null;
  const actionDisabled = !referenceDiagramReady || !hasRoute || unavailable;
  const retry = (
    <button type="button" className="link small" disabled={actionDisabled} onClick={onGenerate}>
      Try again
    </button>
  );
  const regenerate = (
    <button type="button" className="link small" disabled={actionDisabled} onClick={onGenerate}>
      Regenerate
    </button>
  );
  const failureText = "The explanation above still applies. This model couldn't draw a usable worked diagram.";

  if (job) {
    return (
      <div className="study-reference-diagram" role="status">
        <strong>Worked diagram</strong>
        <p className="study-reference-diagram-state">
          <span className="study-reference-diagram-progress" aria-hidden="true" />
          {job.state === "waiting" ? "Worked diagram will start after marking finishes." : "Drawing a worked diagram..."}
        </p>
      </div>
    );
  }

  if (entry?.status === "ready" && validation?.ok) {
    const check = question.page > 0 ? `Check against page ${question.page}.` : "Check against the source material.";
    return (
      <figure className="study-reference-diagram" aria-label="Worked diagram">
        {imageUrl && (
          <img src={imageUrl} alt={`Worked diagram for: ${question.prompt}`} />
        )}
        <figcaption>
          <div className="study-reference-diagram-heading">
            <strong>Worked diagram</strong>
            <span className="study-reference-diagram-badge">AI-generated</span>
          </div>
          <div className="study-reference-diagram-meta">
            <small className="study-reference-diagram-model" title={entry.model}>{entry.model}</small>
            <small>{check}</small>
          </div>
          {regenerationFailure ? (
            <div className="study-reference-diagram-regeneration" role="status">
              <p className="study-reference-diagram-failure">{failureText}</p>
              {retry}
            </div>
          ) : (
            <div className="study-reference-diagram-actions">{regenerate}</div>
          )}
        </figcaption>
      </figure>
    );
  }

  if (entry || regenerationFailure) {
    return (
      <div className="study-reference-diagram" role="status">
        <strong>Worked diagram</strong>
        <p className="study-reference-diagram-failure">{failureText}</p>
        <div className="study-reference-diagram-actions">
          {retry}
          {openModels}
        </div>
      </div>
    );
  }

  if (!referenceDiagramReady || !hasRoute || unavailable) {
    return (
      <div className="study-reference-diagram" role="status">
        <strong>Worked diagram</strong>
        <p className="study-reference-diagram-state">Download a model to generate a worked diagram for this question.</p>
        {openModels && <div className="study-reference-diagram-actions">{openModels}</div>}
      </div>
    );
  }

  return (
    <div className="study-reference-diagram" role="status">
      <strong>Worked diagram</strong>
      <p className="study-reference-diagram-state">
        <span className="study-reference-diagram-progress" aria-hidden="true" />
        Drawing a worked diagram...
      </p>
    </div>
  );
}

interface Props {
  pdf: PDFDocumentProxy;
  docId: string;
  docName: string;
  tab: StudyTab;
  onGoToPage: (page: number) => void;
  onRecognizeText: () => void;
  generationRequest: { tab: "quiz" | "exam" | "flashcards"; id: number; mode?: TestMode; examType?: ExamType; count?: number; pages?: number[] | null } | null;
  generationProgress?: number | null;
  onGenerateTest?: (request: TestGenerationRequest, onPartial?: (paper: ExamPaper | null) => void) => Promise<ExamPaper | null>;
  onCancelGeneration?: () => void;
  onScoreItem?: (request: TestScoreRequest) => Promise<TestScoreOutcome>;
  onGenerateReferenceDiagram?: (request: TestReferenceDiagramRequest) => Promise<ReferenceDiagramOutcome>;
  resolveScoreRoutes?: (question: ExamQuestion) => ScoreRoute[];
  imageScoringSupported?: boolean;
  referenceDiagramReady?: boolean;
  onOpenModels?: () => void;
  persist: boolean;
}

export interface TestLabels {
  mode: string;
  start: string;
  makeNew: string;
  past: string;
  end: string;
  cancel: string;
  lastResult: string;
  insights: string;
}

export function testLabels(mode: TestMode): TestLabels {
  return mode === "quiz" ? {
    mode: "Practice quiz",
    start: "Start quiz",
    makeNew: "Make a new quiz",
    past: "Past quizzes",
    end: "End",
    cancel: "Cancel",
    lastResult: "Last result",
    insights: "Performance & insights",
  } : {
    mode: "Practice examination",
    start: "Start examination",
    makeNew: "Make a new examination",
    past: "Past examinations",
    end: "End",
    cancel: "Cancel",
    lastResult: "Last result",
    insights: "Performance & insights",
  };
}

export function clampQuestionCount(mode: TestMode, examType: ExamType, value: number): number {
  const blueprint = blueprints[blueprintKeyFor(mode, examType)];
  const bounded = Math.min(30, Math.max(1, Math.trunc(Number(value)) || 1));
  return Math.min(blueprint.maxQuestions, Math.max(blueprint.minQuestions, questionCountForExam(mode, bounded)));
}

export function parseTestPages(input: string, pageCount: number): number[] | null {
  const pages = new Set<number>();
  for (const entry of input.split(/[,\s]+/)) {
    if (!entry) continue;
    const match = /^(\d+)(?:-(\d+))?$/.exec(entry);
    if (!match) continue;
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) continue;
    for (let page = Math.max(1, start); page <= Math.min(pageCount, end); page++) pages.add(page);
  }
  return pages.size ? [...pages].sort((a, b) => a - b) : null;
}

export function parseTestPageRange(from: string, to: string, pageCount: number): number[] | null {
  if (!Number.isFinite(pageCount) || pageCount < 1) return null;
  const fromText = from.trim();
  const toText = to.trim();
  const fromPage = Number(fromText);
  const toPage = Number(toText);
  const hasFrom = fromText !== "" && Number.isFinite(fromPage);
  const hasTo = toText !== "" && Number.isFinite(toPage);
  if (!hasFrom && !hasTo) return null;
  const clamp = (page: number) => Math.min(pageCount, Math.max(1, Math.trunc(page)));
  if (!hasTo) return [clamp(fromPage)];
  if (!hasFrom) return [clamp(toPage)];
  const start = clamp(Math.min(fromPage, toPage));
  const end = clamp(Math.max(fromPage, toPage));
  const pages: number[] = [];
  for (let page = start; page <= end; page++) pages.push(page);
  return pages.length ? pages : null;
}

export function suggestedTestDurationSeconds(questions: (StudyQuestion | ExamQuestion)[]): number {
  if (!questions.length) return 300;
  return questions.reduce((seconds, question) => {
    if (!isExamQuestion(question)) return seconds + 45;
    switch (question.kind) {
      case "truefalse": return seconds + 30;
      case "mcq": return seconds + 45;
      case "objective": return seconds + 60;
      case "theory": return seconds + 180;
      case "essay": return seconds + 360;
      case "drawing": return seconds + 300;
      default: return seconds + 60;
    }
  }, 0);
}

export function filterTestAttempts(attempts: TestAttempt[], mode: TestMode, examType: ExamType = "standard"): TestAttempt[] {
  return attempts.filter(attempt => attempt.mode === mode && (mode !== "exam" || attempt.examType === examType));
}

export function isExamQuestion(question: StudyQuestion | ExamQuestion): question is ExamQuestion {
  return "kind" in question;
}

function ReviewResultSummary({ result }: { result: ScoreResult }) {
  return (
    <div className="study-review-result">
      <span className="study-review-result-main">{result.total}/{result.max} marks · {result.confidence} confidence</span>
      {result.needsReview && (
        <>
          <span className="study-review-separator" aria-hidden="true">·</span>
          <span className="study-review-flag"><Icon name="info" size={12} />needs review</span>
        </>
      )}
    </div>
  );
}

function maskAnswers(text: string, answers: string[]): string {
  return answers.filter(answer => answer.trim().length > 1).reduce((value, answer) => {
    const escaped = answer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return value.replace(new RegExp(escaped, "gi"), "____");
  }, text);
}

export function clueForQuestion(question: StudyQuestion | ExamQuestion): string {
  if (!isExamQuestion(question)) return question.hint?.trim() || `Look again at page ${question.page}.`;
  const answers = [
    ...(question.options ?? []),
    question.answer ?? "",
    question.correctBoolean === undefined ? "" : question.correctBoolean ? "true" : "false",
  ];
  const written = question.hint?.trim();
  if (written) {
    const masked = maskAnswers(written, answers).trim();
    if (masked && !/^_{2,}$/.test(masked)) return masked;
  }
  if (question.kind === "mcq") return `Look again at page ${question.page} and match the prompt to the source text before choosing.`;
  if (question.kind === "truefalse") return `Check page ${question.page} and compare the statement with the document.`;
  return `Find the supporting phrase on page ${question.page}; explain it in your own words.`;
}

function isObjectiveQuestion(question: StudyQuestion | ExamQuestion): boolean {
  if (!isExamQuestion(question)) return true;
  return question.kind === "mcq" || question.kind === "truefalse" || question.kind === "objective";
}

/** Only written and drawing items accept an image, and only in a standard examination. */
export function acceptsImageAnswer(question: StudyQuestion | ExamQuestion, mode: TestMode, examType: ExamType): boolean {
  if (mode !== "exam" || examType !== "standard" || !isExamQuestion(question)) return false;
  return question.kind === "theory" || question.kind === "essay" || question.kind === "drawing";
}

function normalizedAnswer(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.;,!?:'"()]+$/g, "");
}

export function scoreObjective(question: StudyQuestion | ExamQuestion, answer: TestAnswerValue): boolean {
  if (!isExamQuestion(question)) return typeof answer === "number" && answer === question.answer;
  if (question.kind === "mcq") return typeof answer === "number" && answer === resolvedMcqCorrectIndex(question);
  if (question.kind === "truefalse") return typeof answer === "boolean" && answer === question.correctBoolean;
  if (question.kind === "objective") return typeof answer === "string" && normalizedAnswer(answer) === normalizedAnswer(question.answer ?? "");
  return false;
}

function keyAnswer(question: ExamQuestion): string {
  if (question.kind === "mcq") return question.options?.[resolvedMcqCorrectIndex(question)] ?? "";
  if (question.kind === "truefalse") return question.correctBoolean ? "True" : "False";
  return question.answer ?? question.explanation;
}

function sentenceEnd(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function answerLeadFor(question: StudyQuestion | ExamQuestion): string {
  if (!isExamQuestion(question)) {
    const choice = question.choices?.[question.answer]?.trim() ?? "";
    return choice ? `The correct answer is ${sentenceEnd(choice)}` : "";
  }
  if (question.kind === "mcq") {
    const index = resolvedMcqCorrectIndex(question);
    const options = question.options ?? [];
    if (!Number.isInteger(index) || index < 0 || index >= options.length) return "";
    const letter = choiceLetter(index);
    const option = options[index]?.trim() ?? "";
    return option ? `The correct answer is ${letter} — ${sentenceEnd(option)}` : `The correct answer is ${letter}.`;
  }
  if (question.kind === "truefalse") {
    if (question.correctBoolean === undefined) return "";
    return `The correct answer is ${question.correctBoolean ? "True" : "False"}.`;
  }
  if (question.kind === "objective") {
    const answer = question.answer?.trim() ?? "";
    return answer ? `The correct answer is ${sentenceEnd(answer)}` : "";
  }
  return "";
}

function normalizedLeadValue(text: string): string {
  return text.trim().replace(/^[\s"'`*]+|[\s"'`*]+$/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .replace(/[.!?;:,]+$/g, "")
    .trim().toLowerCase();
}

function answerLeadCandidates(question: StudyQuestion | ExamQuestion): string[] {
  const candidates = new Set<string>();
  const add = (value: string | undefined) => {
    const normalized = normalizedLeadValue(value ?? "");
    if (normalized) candidates.add(normalized);
  };
  if (!isExamQuestion(question)) {
    add(question.choices?.[question.answer]);
    return [...candidates];
  }
  if (question.kind === "mcq") {
    const index = resolvedMcqCorrectIndex(question);
    const options = question.options ?? [];
    if (!Number.isInteger(index) || index < 0 || index >= options.length) return [];
    const letter = choiceLetter(index).toLowerCase();
    const option = options[index]?.trim() ?? "";
    add(letter);
    if (option) {
      add(option);
      add(`${letter} - ${option}`);
      add(`${letter}. ${option}`);
      add(`${letter}) ${option}`);
      add(`${letter}: ${option}`);
      add(`${letter} ${option}`);
      add(`${option} (${letter})`);
    }
    return [...candidates];
  }
  if (question.kind === "truefalse") {
    if (question.correctBoolean !== undefined) add(question.correctBoolean ? "True" : "False");
    return [...candidates];
  }
  if (question.kind === "objective") {
    add(question.answer);
    return [...candidates];
  }
  return [];
}

export function stripDuplicateAnswerLead(question: StudyQuestion | ExamQuestion, explanation: string): string {
  if (!explanation) return explanation;
  const match = /^\s*(?:(?:the\s+)?correct\s+answer\s*(?:is|:)\s*|answer\s*:\s*)([\s\S]*)$/i.exec(explanation);
  if (!match) return explanation;
  const rest = match[1];
  const boundary = /[.!?](?=\s|$)/.exec(rest);
  const end = boundary ? boundary.index : rest.length;
  const named = rest.slice(0, end).trim();
  if (!answerLeadCandidates(question).includes(normalizedLeadValue(named))) return explanation;
  return rest.slice(boundary ? end + 1 : rest.length).replace(/^\s+/, "");
}

interface ReviewChoice {
  label: string;
  text: string;
  correct: boolean;
  selected: boolean;
}

function reviewChoices(question: ExamQuestion, answer: TestAnswerValue): ReviewChoice[] | null {
  if (question.kind === "mcq") {
    const selected = typeof answer === "number" ? answer : null;
    const correct = resolvedMcqCorrectIndex(question);
    return (question.options ?? []).map((text, index) => ({
      label: String.fromCharCode(65 + index),
      text,
      correct: index === correct,
      selected: index === selected,
    }));
  }
  if (question.kind === "truefalse") {
    const selected = typeof answer === "boolean" ? (answer ? 0 : 1) : null;
    const correct = question.correctBoolean === undefined ? -1 : question.correctBoolean ? 0 : 1;
    return ["True", "False"].map((text, index) => ({
      label: "",
      text,
      correct: index === correct,
      selected: index === selected,
    }));
  }
  return null;
}

export interface ExplainDetail {
  lead: string;
  answer: string;
  explanation: string;
  criteria: string[];
  page: number;
}

export function explainFor(question: StudyQuestion | ExamQuestion, score?: ScoreResult): ExplainDetail {
  if (!isExamQuestion(question)) {
    return {
      lead: answerLeadFor(question),
      answer: question.hint || question.choices[question.answer] || "",
      explanation: stripDuplicateAnswerLead(question, question.explanation ?? ""),
      criteria: [],
      page: question.page,
    };
  }
  const criteria = score?.criterionScores.map(criterion => {
    const label = criterionLabels[criterion.id] ?? criterion.label;
    return `${label}: ${criterion.marks}/${criterion.max}`;
  }) ?? question.criteria?.map(criterion => criterionLabels[criterion] ?? criterion) ?? [];
  const ownExplanation = stripDuplicateAnswerLead(question, question.explanation ?? "");
  const explanation = score?.note ? (ownExplanation ? `${ownExplanation}\n\n${score.note}` : score.note) : ownExplanation;
  return { lead: answerLeadFor(question), answer: keyAnswer(question), explanation, criteria, page: question.page };
}

export interface TestHelpContext {
  question: StudyQuestion | ExamQuestion;
  index: number;
  questionCount?: number;
  mode: TestMode;
  examType: ExamType;
  answer: TestAnswerValue;
  paper?: ExamPaper | null;
  attempt?: TestAttempt | null;
}

function choiceLetter(index: number): string {
  return index >= 0 && index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

function testChoices(question: StudyQuestion | ExamQuestion): string[] {
  return isExamQuestion(question) ? question.options ?? [] : question.choices;
}

function readableTestAnswer(question: StudyQuestion | ExamQuestion, answer: TestAnswerValue): string {
  if (answer === null) return "No answer.";
  if (typeof answer === "number") {
    const choice = testChoices(question)[answer];
    return choice === undefined ? `Selected option ${answer + 1} (not listed).` : `Selected ${choiceLetter(answer)}. ${choice}`;
  }
  if (typeof answer === "boolean") return answer ? "Selected True." : "Selected False.";
  if (typeof answer === "string") return answer.trim() ? `Typed: ${answer.trim()}` : "Typed an empty answer.";
  if ("dataUrl" in answer) {
    const notes = answer.text?.trim();
    return notes ? `Image answer attached with typed notes: ${notes}` : "Image answer attached with no typed notes.";
  }
  return "Unrecognized answer.";
}

function readableCorrectAnswer(question: StudyQuestion | ExamQuestion): string {
  if (!isExamQuestion(question)) {
    const choice = question.choices[question.answer];
    return choice === undefined ? `Answer choice ${question.answer + 1} (not listed).` : `${choiceLetter(question.answer)}. ${choice}`;
  }
  if (question.kind === "mcq") {
    const index = resolvedMcqCorrectIndex(question);
    const option = question.options?.[index];
    if (index >= 0 && option !== undefined) return `${choiceLetter(index)}. ${option}`;
  }
  if (question.kind === "truefalse" && question.correctBoolean !== undefined) {
    return question.correctBoolean ? "True" : "False";
  }
  if (question.answer?.trim()) return question.answer.trim();
  if (question.kind === "theory" || question.kind === "essay" || question.kind === "drawing") {
    return "Open response; use the rubric criteria and explanation.";
  }
  return keyAnswer(question).trim() || "See the explanation.";
}

function hasTestResponse(answer: TestAnswerValue): boolean {
  if (answer === null) return false;
  if (typeof answer === "string") return answer.trim().length > 0;
  if (typeof answer === "object" && "dataUrl" in answer) return !!answer.dataUrl || !!answer.text?.trim();
  return true;
}

/** Ground the temporary Ask AI chat in the same question, scoring, and review data the feedback UI shows. */
export function buildTestHelpRequest(context: TestHelpContext): InlineTestHelpRequest {
  const { question, index, questionCount, mode, examType, answer, paper, attempt } = context;
  const examQuestion = isExamQuestion(question) ? question : null;
  const kind = examQuestion?.kind ?? "mcq";
  const choices = testChoices(question);
  const marks = markOf(question);
  const objective = isObjectiveQuestion(question);
  const result = attempt?.scoreResults.find(item => item.questionId === question.id);
  const matchesKey = objective ? scoreObjective(question, answer) : null;
  const answered = hasTestResponse(answer);
  const credited = result ? result.total > 0 : objective ? !!matchesKey : null;
  const creditParts: string[] = [];
  if (credited === null) {
    creditParts.push("Not yet marked.");
  } else {
    creditParts.push(credited ? "Credited as correct." : "Not credited.");
    if (!result && objective) creditParts.push("Based on the answer key.");
  }
  if (result) creditParts.push(`Item marks: ${result.total}/${result.max}.`);
  if (result && objective && credited !== matchesKey) {
    creditParts.push(matchesKey
      ? "MISMATCH: the selected answer matches the answer key but was not credited."
      : "MISMATCH: the selected answer does not match the answer key but was credited as correct.");
  }
  if (result && credited && !answered) {
    creditParts.push("MISMATCH: no answer was submitted but the item was credited.");
  }
  if (result?.needsReview) creditParts.push("The scorer flagged this item for review.");
  const rubricLines: string[] = [];
  if (examQuestion?.criteria?.length) rubricLines.push(examQuestion.criteria.join("; "));
  const rubricId = result?.rubricId ?? examQuestion?.rubricId;
  if (rubricId) {
    const rubric = rubricFor(rubricId, examQuestion?.kind === "drawing" ? resolveLabelsRequired(examQuestion) : true);
    rubricLines.push(`${rubric.label} (${rubric.total} marks): ${rubric.criteria.map(criterion => `${criterion.label} (${criterion.max})`).join("; ")}`);
  }
  const criterionLines = result?.criterionScores.map(criterion =>
    `${criterion.label}: ${criterion.marks}/${criterion.max}${criterion.evidence.trim() ? ` — ${criterion.evidence.trim()}` : ""}`) ?? [];
  const sourceExcerpt = examQuestion?.source?.trim() || "No separate source excerpt was provided.";
  const label = testLabels(mode).mode;
  const examLabel = examType === "basic" ? "Entrance (basic)" : "Standard";
  const total = questionCount ? `${index + 1} of ${questionCount}` : String(index + 1);
  const lines = [
    "Help the learner understand this test question. You are a friendly, encouraging study coach speaking directly to the learner, not a grader proving a verdict. Do not change their answer or regrade it.",
    "",
    "Test context:",
    "Use these reference notes only for accuracy; never repeat these labels or instructions to the learner.",
    `- Test: ${label} (${mode}), ${examLabel} examination`,
    `- Question: ${total}`,
    `- Question kind: ${kind}`,
    `- Marks: ${marks}`,
    `- Prompt: ${question.prompt}`,
    ...(choices.length ? ["Options:", ...choices.map((choice, choiceIndex) => `  ${choiceLetter(choiceIndex)}. ${choice}`)] : []),
    `- Source page: ${question.page}`,
    `- Source excerpt: ${sourceExcerpt}`,
    `- Learner's selected answer: ${readableTestAnswer(question, answer)}`,
    `- Correct answer/key: ${readableCorrectAnswer(question)}`,
    `- Credit result: ${creditParts.join(" ")}`,
    `- Explanation: ${question.explanation}`,
    `- Rubric criteria: ${rubricLines.length ? rubricLines.join(" | ") : "None."}`,
    `- Criterion marks: ${criterionLines.length ? criterionLines.join(" | ") : "None recorded."}`,
    `- Scorer notes: ${result?.note?.trim() || "None."}`,
    ...(attempt ? [`- Overall test result: ${attempt.correct}/${attempt.total} marks`] : []),
    "",
    "Instructions:",
    `1. Teach the idea in a natural, conversational voice. Confirm a right choice warmly, or gently clear up a mix-up, using the question and source on page ${question.page}.`,
    "2. Never use a verdict-like opening such as \"Your answer ... is wrong because\". If the choice is wrong, acknowledge what may have made it tempting and then explain the correct idea in plain language. For example: \"Option D is a common mix-up here - the passage actually says ...\".",
    `3. Cite page ${question.page} and point to the relevant source excerpt or reference note without repeating these instructions or reference notes.`,
    "4. If the recorded result conflicts with the selected answer or answer key (for example, a wrong option or response was credited as correct, or a correct answer was not credited), say naturally that the recorded mark may need review before explaining the relevant content.",
    credited === null
      ? "5. This written/drawing item is not yet marked. Say that it has not been marked yet; do not invent a mark."
      : "5. Use the marks above as facts, but do not regrade the answer.",
    "6. Keep the explanation clear, focused, and concise.",
  ];
  const prompt = lines.join("\n");
  const transcript = paper ? examPaperTranscript(paper, 3500) : "";
  const documentText = [prompt, transcript ? `\n[Test paper transcript]\n${transcript}` : ""].join("\n").trim();
  return {
    prompt,
    document: {
      name: `Test help · ${label} · page ${question.page}`,
      text: documentText,
      truncated: false,
      recognized: true,
    },
  };
}

export function criteriaForMode(mode: TestMode, examType: ExamType, paper: ExamPaper | null = null): { rubrics: ReturnType<typeof rubricFor>[]; note: string } {
  if (mode === "quiz" || examType === "basic") {
    return {
      rubrics: [],
      note: "Every item is objective and carries one mark. Answers are compared with the document's answer key; no written or image answer is required.",
    };
  }
  const ids = new Set<RubricId>(["theory-short", "coem", "drawing-biology", "drawing-technical", "drawing-general"]);
  const drawingLabels = new Map<RubricId, boolean>();
  for (const question of paper?.questions ?? []) {
    if (!question.rubricId) continue;
    ids.add(question.rubricId);
    if (question.kind === "drawing") {
      const labelsRequired = resolveLabelsRequired(question);
      drawingLabels.set(question.rubricId, (drawingLabels.get(question.rubricId) ?? false) || labelsRequired);
    }
  }
  return {
    rubrics: [...ids].map(id => rubricFor(
      id,
      id.startsWith("drawing-") ? drawingLabels.get(id) ?? true : true,
    )),
    note: "Theory and drawing items are marked with the criteria below. Image answers are marked by a vision-capable model, local or online; a typed answer always works.",
  };
}

function markOf(question: StudyQuestion | ExamQuestion): number {
  return isExamQuestion(question) ? question.marks : 1;
}

export function paperFromAttempt(attempt: TestAttempt, docId: string): ExamPaper {
  return {
    id: attempt.paperId ?? `quiz-${docId}`,
    mode: attempt.mode,
    examType: attempt.examType,
    title: testLabels(attempt.mode).mode,
    instructions: "",
    questions: attempt.questions.filter((question): question is ExamQuestion => isExamQuestion(question)),
    totalMarks: attempt.total,
    blueprint: {},
    generatedAt: attempt.completedAt,
    model: "",
    reviewNotes: [],
  };
}

export function StudyTools({ pdf, docId, docName: _docName, tab, onGoToPage, onRecognizeText, generationRequest, generationProgress = null, onGenerateTest, onCancelGeneration, onScoreItem, onGenerateReferenceDiagram, resolveScoreRoutes, imageScoringSupported = false, referenceDiagramReady = false, onOpenModels, persist }: Props) {
  const [study, setStudy] = useState<DocumentStudy | null>(null);
  const studyRef = useRef<DocumentStudy | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [, setScoreVersion] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [mode, setMode] = useState<TestMode>("quiz");
  const [examType, setExamType] = useState<ExamType>("basic");
  const [runningTest, setRunningTest] = useState(false);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [answer, setAnswer] = useState<TestAnswerValue>(null);
  const [runningQuestions, setRunningQuestions] = useState<(StudyQuestion | ExamQuestion)[]>([]);
  const [runningPaperId, setRunningPaperId] = useState<string | undefined>(undefined);
  const [reviewQueue, setReviewQueue] = useState<DocumentStudy["flashcards"]>([]);
  const [reviewTotal, setReviewTotal] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [answers, setAnswers] = useState<TestAnswerValue[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [summaryIndex, setSummaryIndex] = useState(0);
  const [quizLimit, setQuizLimit] = useState(8);
  const [pageFrom, setPageFrom] = useState("");
  const [pageTo, setPageTo] = useState("");
  const [timerRemainingMs, setTimerRemainingMs] = useState(0);
  const [timerEndAt, setTimerEndAt] = useState<number | null>(null);
  const [timerSuggestedMs, setTimerSuggestedMs] = useState(300_000);
  const [timerMinutes, setTimerMinutesState] = useState(5);
  const [reviewAttempt, setReviewAttempt] = useState<TestAttempt | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [explainIndex, setExplainIndex] = useState<number | null>(null);
  const [, setDiagramVersion] = useState(0);
  const [regenerationFailures, setRegenerationFailures] = useState<Record<string, true>>({});
  const [diagramUnavailable, setDiagramUnavailable] = useState<Record<string, string>>({});
  const [inlineHelp, setInlineHelp] = useState<{ location: "feedback" | "explanation" | "review"; index: number } | null>(null);
  const [hintOpen, setHintOpen] = useState(false);
  useEffect(() => setHintOpen(false), [questionIndex]);
  useEffect(() => {
    setInlineHelp(null);
  }, [docId, tab, questionIndex, runningTest, reviewing, mode, examType, reviewAttempt?.id, explainIndex]);
  const [imageAnswer, setImageAnswer] = useState<string | null>(null);
  const [insights, setInsights] = useState<StudyInsights | null>(null);
  const labels = testLabels(mode);
  const selectedPages = parseTestPageRange(pageFrom, pageTo, pdf.numPages);
  const activePaper = useMemo(() => {
    const paper = study?.paper;
    if (!paper || paper.mode !== mode || (mode === "exam" && paper.examType !== examType)) return null;
    return canonicalizeExamPaper(paper);
  }, [study?.paper, mode, examType]);
  const questions: (StudyQuestion | ExamQuestion)[] = activePaper?.questions ?? (mode === "quiz" ? study?.quiz ?? [] : []);
  const reviewQuestions = reviewAttempt?.questions ?? [];
  const reviewAnswers = reviewAttempt?.answers ?? [];
  const openExplainQuestion = reviewing && reviewAttempt && explainIndex !== null
    ? reviewQuestions[explainIndex] ?? null : null;
  const openExplainKey = openExplainQuestion && reviewAttempt
    ? diagramKeyFor(reviewAttempt.id, openExplainQuestion.id) : null;
  const testTimer = useRef(createActiveTimer(Date.now()));
  const cardTimer = useRef(createActiveTimer(Date.now()));
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const timerPausedRef = useRef(false);
  const runningTestRef = useRef(false);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const activeTestWriteRef = useRef(0);
  const partialPaperRef = useRef<ExamPaper | null>(null);
  const generationRunRef = useRef(0);
  const cancelledRunRef = useRef(0);
  const restoredFor = useRef<string | null>(null);
  const finishingRef = useRef(false);
  const reviewAttemptRef = useRef<TestAttempt | null>(null);
  const scoreJobsRef = useRef<Map<number, ScoreJob>>(new Map());
  const scorePumpRef = useRef(false);
  const scoreTokenRef = useRef(0);
  const retryOrderRef = useRef(0);
  const diagramJobsRef = useRef<Map<string, DiagramJob>>(new Map());
  const diagramActiveRef = useRef<DiagramJob | null>(null);
  const openExplainKeyRef = useRef<string | null>(openExplainKey);
  const activityRecordedRef = useRef(new Map<string, TestAttempt>());
  const onScoreItemRef = useRef(onScoreItem);
  const onGenerateReferenceDiagramRef = useRef(onGenerateReferenceDiagram);
  const resolveScoreRoutesRef = useRef(resolveScoreRoutes);
  const mountedRef = useRef(true);
  const runningQuestionsRef = useRef(runningQuestions);
  const runningPaperIdRef = useRef(runningPaperId);
  const runningAttemptIdRef = useRef<string | undefined>(undefined);
  const modeRef = useRef(mode);
  const examTypeRef = useRef(examType);
  timerPausedRef.current = timerEndAt === null;
  runningTestRef.current = runningTest;
  openExplainKeyRef.current = openExplainKey;
  onScoreItemRef.current = onScoreItem;
  onGenerateReferenceDiagramRef.current = onGenerateReferenceDiagram;
  resolveScoreRoutesRef.current = resolveScoreRoutes;
  studyRef.current = study;
  reviewAttemptRef.current = reviewAttempt;
  runningQuestionsRef.current = runningQuestions;
  runningPaperIdRef.current = runningPaperId;
  modeRef.current = mode;
  examTypeRef.current = examType;
  const legacyRebuilt = useRef(false);

  const bumpScore = () => {
    if (mountedRef.current) setScoreVersion(version => version + 1);
  };

  const bumpDiagram = () => {
    if (mountedRef.current) setDiagramVersion(version => version + 1);
  };

  const cancelDiagrams = () => {
    for (const job of diagramJobsRef.current.values()) job.controller?.abort();
    const hadJobs = diagramJobsRef.current.size > 0 || diagramActiveRef.current !== null;
    diagramJobsRef.current.clear();
    diagramActiveRef.current = null;
    if (mountedRef.current) {
      setRegenerationFailures(previous => Object.keys(previous).length ? {} : previous);
      setDiagramUnavailable(previous => Object.keys(previous).length ? {} : previous);
    }
    if (hadJobs) bumpDiagram();
  };

  const cancelScoring = () => {
    cancelDiagrams();
    scoreTokenRef.current += 1;
    for (const job of scoreJobsRef.current.values()) job.controller?.abort();
    scoreJobsRef.current.clear();
    scorePumpRef.current = false;
    finishingRef.current = false;
    if (mountedRef.current) {
      setFinishing(false);
      setScoreVersion(version => version + 1);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelScoring();
    };
  }, []);

  useEffect(() => {
    if (tab !== "quiz") cancelScoring();
  }, [tab]);

  const clearLocalTest = () => {
    cancelScoring();
    runningTestRef.current = false;
    testTimer.current = createActiveTimer(Date.now());
    setRunningTest(false);
    setReviewing(false);
    storeReviewAttempt(null);
    setQuestionIndex(0);
    setAnswer(null);
    setAnswers([]);
    setExplainIndex(null);
    setHintOpen(false);
    setImageAnswer(null);
    setRunningQuestions([]);
    setRunningPaperId(undefined);
    runningAttemptIdRef.current = undefined;
    setConfirmCancel(false);
    setTimerEndAt(null);
    setTimerRemainingMs(0);
  };

  useEffect(() => {
    const bump = () => {
      const now = Date.now();
      if (tabRef.current === "quiz" && runningTestRef.current) markActiveTime(testTimer.current, now);
      if (tabRef.current === "flashcards") markActiveTime(cardTimer.current, now);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") bump();
    };
    window.addEventListener("pointerdown", bump, { passive: true });
    window.addEventListener("pointermove", bump, { passive: true });
    window.addEventListener("keydown", bump);
    window.addEventListener("wheel", bump, { passive: true });
    window.addEventListener("touchstart", bump, { passive: true });
    window.addEventListener("scroll", bump, { passive: true, capture: true });
    window.addEventListener("focus", bump);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("pointermove", bump);
      window.removeEventListener("keydown", bump);
      window.removeEventListener("wheel", bump);
      window.removeEventListener("touchstart", bump);
      window.removeEventListener("scroll", bump, true);
      window.removeEventListener("focus", bump);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!runningTest || tab !== "quiz") return;
    accrueActiveTime(testTimer.current, Date.now(), false);
    const tick = () => accrueActiveTime(
      testTimer.current,
      Date.now(),
      !timerPausedRef.current && document.visibilityState === "visible" && document.hasFocus(),
    );
    const interval = window.setInterval(tick, 1_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
      tick();
    };
  }, [runningTest, tab]);

  useEffect(() => {
    if (!runningTest || tab !== "quiz" || timerEndAt === null) return;
    const tick = () => {
      const remaining = timerEndAt - Date.now();
      if (remaining > 0) {
        setTimerRemainingMs(remaining);
        return;
      }
      setTimerRemainingMs(0);
      setTimerEndAt(null);
      void playAlert("chime", 0.6);
    };
    tick();
    const interval = window.setInterval(tick, 1_000);
    return () => window.clearInterval(interval);
  }, [runningTest, tab, timerEndAt]);

  useEffect(() => {
    if (tab !== "flashcards" || !reviewQueue[0]) return;
    cardTimer.current = createActiveTimer(Date.now());
    const tick = () => accrueActiveTime(
      cardTimer.current,
      Date.now(),
      document.visibilityState === "visible" && document.hasFocus(),
    );
    const interval = window.setInterval(tick, 1_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
      tick();
    };
  }, [reviewQueue[0]?.id, tab]);

  useEffect(() => {
    let active = true;
    if (restoredFor.current !== null && restoredFor.current !== docId) {
      clearLocalTest();
      studyRef.current = null;
      setStudy(null);
      setError("");
    }
    if (!persist) {
      restoredFor.current = docId;
      studyRef.current = emptyDocumentStudy(docId);
      setStudy(studyRef.current);
      setQuizLimit(8);
      setSummaryIndex(0);
      setReviewQueue([]);
      setReviewTotal(0);
      return () => { active = false; };
    }
    const refresh = async () => {
      try {
        let saved = await getDocumentStudy(docId);
        const summaries = ensureSummaryWindows(saved.summaries, pdf.numPages);
        if (summaries.length !== saved.summaries.length ||
          summaries.some((section, index) => section.startPage !== saved.summaries[index]?.startPage)) {
          saved = await updateDocumentStudy(docId, current => ({ ...current, summaries }));
        }
        if (active) {
          studyRef.current = saved;
          setStudy(saved);
          setQuizLimit(saved.quizLimit || Math.min(30, Math.max(1, saved.quiz.length || 8)));
          setSummaryIndex(Math.min(Math.max(0, saved.summaryIndex), Math.max(0, saved.summaries.length - 1)));
          const due = saved.flashcards.filter(card => card.dueAt <= Date.now());
          const queue = due.length ? due : saved.flashcards;
          setReviewQueue(queue);
          setReviewTotal(queue.length);
          setError("");
          if (restoredFor.current !== docId) {
            restoredFor.current = docId;
            if (saved.activeTest) restoreActiveTest(saved.activeTest);
          }
        }
      } catch (error) {
        if (active) {
          const message = error instanceof Error && error.message.startsWith("Saved test progress is invalid")
            ? error.message
            : "Couldn't load saved study materials. Check storage access and try again.";
          setError(message);
        }
      }
    };
    void refresh();
    const channel = new BroadcastChannel("margin:study-changed");
    channel.onmessage = event => {
      if (event.data?.cleared || event.data?.docId === docId) void refresh();
    };
    return () => { active = false; channel.close(); };
  }, [docId, persist, pdf.numPages]);

  useEffect(() => {
    if (!study) return;
    setSummaryIndex(index => Math.min(Math.max(0, index), Math.max(0, study.summaries.length - 1)));
  }, [study?.summaries.length]);

  useEffect(() => {
    if (reviewAttempt) return;
    let active = true;
    void getStudyActivities().then(list => {
      if (active) setInsights(studyInsights(list, new Set([docId])));
    }).catch(() => { if (active) setInsights(null); });
    return () => { active = false; };
  }, [docId, reviewAttempt, study?.quizHistory.length]);

  const existingAttemptIdFor = (
    nextQuestions: (StudyQuestion | ExamQuestion)[],
    paperId: string | undefined,
    modeValue: TestMode,
    examTypeValue: ExamType,
  ) => {
    const series = attemptSeriesKey({ id: "", paperId, mode: modeValue, examType: examTypeValue, questions: nextQuestions });
    if (series.startsWith("attempt:")) return undefined;
    return studyRef.current?.quizHistory.find(item => attemptSeriesKey(item) === series)?.id;
  };

  const restoreActiveTest = (session: ActiveTestSession) => {
    cancelScoring();
    const now = Date.now();
    const remaining = session.timer.endAt === null
      ? session.timer.remainingMs
      : Math.max(0, session.timer.endAt - now);
    const currentAnswer = session.answers[session.questionIndex] ?? null;
    const restoredQuestions = session.questions.map(question => isExamQuestion(question)
      ? canonicalizeExamQuestion(question) : question);
    testTimer.current = createActiveTimer(now);
    testTimer.current.totalMs = session.timer.elapsedMs;
    runningTestRef.current = true;
    runningQuestionsRef.current = restoredQuestions;
    runningPaperIdRef.current = session.paperId;
    runningAttemptIdRef.current = session.attemptId ?? existingAttemptIdFor(
      restoredQuestions, session.paperId, session.mode, session.examType,
    );
    modeRef.current = session.mode;
    examTypeRef.current = session.examType;
    setMode(session.mode);
    setExamType(session.examType);
    setRunningQuestions(restoredQuestions);
    setRunningPaperId(session.paperId);
    setAnswers(session.answers);
    setQuestionIndex(session.questionIndex);
    setAnswer(currentAnswer);
    setImageAnswer(currentAnswer && typeof currentAnswer === "object" && "dataUrl" in currentAnswer
      ? currentAnswer.dataUrl : null);
    setReviewing(false);
    storeReviewAttempt(null);
    setExplainIndex(null);
    setHintOpen(false);
    setConfirmCancel(false);
    setTimerSuggestedMs(session.timer.suggestedMs);
    setTimerMinutesState(session.timer.minutes);
    setTimerRemainingMs(remaining);
    setTimerEndAt(session.timer.endAt !== null && remaining > 0 ? session.timer.endAt : null);
    setRunningTest(true);
  };

  const resetTestState = () => {
    const wasRunning = runningTestRef.current;
    clearLocalTest();
    if (wasRunning) void persistActiveTest(null);
  };

  const timerSnapshot = (now: number, overrides: Partial<ActiveTestSession["timer"]> = {}) => {
    if (overrides.elapsedMs === undefined) {
      accrueActiveTime(testTimer.current, now,
        timerEndAt !== null && document.visibilityState === "visible" && document.hasFocus());
    }
    const endAt = overrides.endAt !== undefined ? overrides.endAt : timerEndAt;
    return {
      remainingMs: overrides.remainingMs ?? (endAt === null ? timerRemainingMs : Math.max(0, endAt - now)),
      endAt,
      suggestedMs: overrides.suggestedMs ?? timerSuggestedMs,
      minutes: overrides.minutes ?? timerMinutes,
      elapsedMs: overrides.elapsedMs ?? testTimer.current.totalMs,
    };
  };

  const activeSession = (
    now: number,
    overrides: Partial<Pick<ActiveTestSession, "mode" | "examType" | "questions" | "answers" | "questionIndex" | "paperId" | "attemptId" | "timer">> = {},
  ): ActiveTestSession => {
    const paperId = "paperId" in overrides ? overrides.paperId : runningPaperId;
    const attemptId = "attemptId" in overrides ? overrides.attemptId : runningAttemptIdRef.current;
    return {
      version: 1,
      mode: overrides.mode ?? mode,
      examType: overrides.examType ?? examType,
      questions: overrides.questions ?? runningQuestions,
      answers: overrides.answers ?? answers,
      questionIndex: overrides.questionIndex ?? questionIndex,
      ...(paperId ? { paperId } : {}),
      ...(attemptId ? { attemptId } : {}),
      timer: overrides.timer ?? timerSnapshot(now),
    };
  };

  const toggleTimer = () => {
    primeAudio();
    const now = Date.now();
    markActiveTime(testTimer.current, now);
    if (timerEndAt !== null) {
      const remaining = Math.max(0, timerEndAt - now);
      setTimerRemainingMs(remaining);
      setTimerEndAt(null);
      if (runningTestRef.current) {
        void persistActiveTest(activeSession(now, { timer: timerSnapshot(now, { endAt: null, remainingMs: remaining }) }));
      }
      return;
    }
    if (timerRemainingMs > 0) {
      const endAt = now + timerRemainingMs;
      setTimerEndAt(endAt);
      if (runningTestRef.current) {
        void persistActiveTest(activeSession(now, { timer: timerSnapshot(now, { endAt, remainingMs: timerRemainingMs }) }));
      }
    }
  };

  const setTimerMinutes = (value: number) => {
    const now = Date.now();
    const minutes = Math.min(180, Math.max(1, Math.trunc(Number(value)) || 1));
    const ms = minutes * 60_000;
    const endAt = now + ms;
    setTimerMinutesState(minutes);
    setTimerRemainingMs(ms);
    setTimerEndAt(endAt);
    if (runningTestRef.current) {
      void persistActiveTest(activeSession(now, {
        timer: timerSnapshot(now, { endAt, remainingMs: ms, minutes }),
      }));
    }
  };

  const resetTimer = () => {
    const now = Date.now();
    const endAt = now + timerSuggestedMs;
    setTimerMinutesState(Math.max(1, Math.ceil(timerSuggestedMs / 60_000)));
    setTimerRemainingMs(timerSuggestedMs);
    setTimerEndAt(endAt);
    if (runningTestRef.current) {
      void persistActiveTest(activeSession(now, {
        timer: timerSnapshot(now, { endAt, remainingMs: timerSuggestedMs }),
      }));
    }
  };

  const enqueueSave = <T,>(task: () => Promise<T>) => {
    const run = saveChain.current.then(task);
    saveChain.current = run.then(() => undefined, () => undefined);
    return run;
  };

  const saveNow = async (update: (current: DocumentStudy) => DocumentStudy): Promise<DocumentStudy | null> => {
    setError("");
    if (!persist) {
      const next = update(studyRef.current ?? emptyDocumentStudy(docId));
      studyRef.current = next;
      setStudy(next);
      return next;
    }
    try {
      const saved = await updateDocumentStudy(docId, update);
      studyRef.current = saved;
      setStudy(saved);
      const channel = new BroadcastChannel("margin:study-changed");
      channel.postMessage({ docId });
      channel.close();
      return saved;
    } catch {
      setError("Couldn't save this study material. Check available storage and try again.");
      return null;
    }
  };

  const save = (update: (current: DocumentStudy) => DocumentStudy) => enqueueSave(() => saveNow(update));
  const queueSave = save;

  const persistActiveTest = (session: ActiveTestSession | null, immediate = false) => {
    const write = ++activeTestWriteRef.current;
    const task = async () => {
      if (write !== activeTestWriteRef.current) return true;
      if (!persist) return true;
      try {
        await updateDocumentStudy(docId, current => ({ ...current, activeTest: session }));
        return true;
      } catch {
        setError("Couldn't save your test progress. Check available storage and try again.");
        return false;
      }
    };
    if (!immediate) return enqueueSave(task);
    const run = task();
    saveChain.current = Promise.all([saveChain.current, run]).then(() => undefined, () => undefined);
    return run;
  };

  const storeReviewAttempt = (next: TestAttempt | null) => {
    reviewAttemptRef.current = next;
    if (mountedRef.current) setReviewAttempt(next);
  };

  const pendingMarkFor = (job: ScoreJob): PendingMark => ({
    questionId: job.question.id,
    automaticRequests: job.automaticRequests,
    next: job.next,
    ...(job.lastError ? { lastError: job.lastError } : {}),
    ...(job.rejectedRouteIds.length ? { rejectedRoutes: [...job.rejectedRouteIds] } : {}),
  });

  const recordAttemptActivity = (finished: TestAttempt) => {
    if (!persist || activityRecordedRef.current.get(finished.id) === finished) return;
    activityRecordedRef.current.set(finished.id, finished);
    void recordStudyActivity({
      kind: finished.mode === "exam" ? "exam" : "quiz",
      mode: finished.mode,
      examType: finished.examType,
      docId,
      attemptId: finished.id,
      ...(finished.paperId ? { paperId: finished.paperId } : {}),
      at: finished.completedAt,
      durationMs: finished.durationMs,
      correct: finished.correct,
      total: finished.total,
      criterionScores: finished.criterionScores,
      imageScoringCount: finished.imageScoringCount,
    }).catch(() => setError("Your result was saved, but its study activity couldn't be recorded."));
  };

  const savePendingAttempt = async (updated: TestAttempt) => {
    let merged = updated;
    const saved = await enqueueSave(() => saveNow(current => {
      const existing = current.quizHistory.find(item => item.id === updated.id);
      merged = existing ? preserveReferenceDiagrams(updated, existing) : updated;
      return {
        ...current,
        quizHistory: current.quizHistory.map(item => item.id === updated.id ? merged : item),
      };
    }));
    if (!saved) return false;
    storeReviewAttempt(merged);
    return true;
  };

  const completePendingAttempt = async (updated: TestAttempt) => {
    let merged = updated;
    const saved = await enqueueSave(() => saveNow(current => {
      const existing = current.quizHistory.find(item => item.id === updated.id);
      if (!existing?.marking) return current;
      merged = preserveReferenceDiagrams(updated, existing);
      return appendQuizAttempt(current, merged);
    }));
    if (!saved) return false;
    storeReviewAttempt(merged);
    recordAttemptActivity(merged);
    return true;
  };

  const persistReferenceDiagram = async (
    attemptId: string,
    questionId: string,
    diagram: ReferenceDiagram,
    signal?: AbortSignal,
  ) => {
    if (signal?.aborted) return false;
    const saved = await enqueueSave(async () => {
      if (signal?.aborted) return null;
      return saveNow(current => signal?.aborted ? current : saveReferenceDiagram(current, attemptId, questionId, diagram));
    });
    if (!saved || signal?.aborted) return false;
    const current = reviewAttemptRef.current;
    if (current?.id === attemptId) {
      const stored = saved.quizHistory.find(item => item.id === attemptId);
      storeReviewAttempt(stored ? withReferenceDiagram(current, questionId, stored.referenceDiagrams?.[questionId] ?? diagram) : withReferenceDiagram(current, questionId, diagram));
    }
    return true;
  };

  const scoreJobFor = (
    index: number,
    value: TestAnswerValue,
    source = runningQuestionsRef.current,
    modeValue = modeRef.current,
    examValue = examTypeRef.current,
  ): ScoreJob | null => {
    const question = source[index];
    if (!question || !isExamQuestion(question) || isObjectiveQuestion(question) || !hasTestResponse(value)) return null;
    const answer = cloneTestAnswer(value);
    const image = acceptsImageAnswer(question, modeValue, examValue)
      && answer && typeof answer === "object" && "dataUrl" in answer ? answer.dataUrl : undefined;
    return {
      index, question, answer, ...(image ? { image } : {}), state: "queued",
      automaticRequests: 0, repaired: false, usedRouteIds: [], rejectedRouteIds: [], passRejectedRouteIds: [],
      next: "auto", priority: index,
    };
  };

  const jobMatches = (job: ScoreJob, candidate: ScoreJob) => (
    job.question.id === candidate.question.id
    && job.question.kind === candidate.question.kind
    && job.question.prompt === candidate.question.prompt
    && job.question.marks === candidate.question.marks
    && sameTestAnswer(job.answer, candidate.answer)
    && job.image === candidate.image
  );

  const routesForQuestion = (question: ExamQuestion): ScoreRoute[] => {
    const resolver = resolveScoreRoutesRef.current;
    if (!resolver) {
      return [{ id: "default", mode: "online", provider: "default", model: "selected", imageSupport: "unknown", selected: true }];
    }
    try {
      const unique = new Map<string, ScoreRoute>();
      for (const route of resolver(question)) {
        if (route?.id && !unique.has(route.id)) unique.set(route.id, route);
      }
      return [...unique.values()];
    } catch {
      return [];
    }
  };

  const scoreRoutesFor = (job: ScoreJob): ScoreRoute[] => routesForQuestion(job.question);

  const scoreStateFor = (job: ScoreJob): ScorePlanState => ({
    requestCount: job.automaticRequests,
    repaired: job.repaired,
    rejectedRouteIds: [...new Set([...job.rejectedRouteIds, ...job.passRejectedRouteIds])],
    usedRouteIds: job.usedRouteIds,
  });

  const nextScoreStep = (job: ScoreJob) => {
    const routes = scoreRoutesFor(job);
    const needsImages = !!job.image;
    if (job.automaticRequests === 0 && !job.lastError) {
      return planInitialScoreAttempt(routes, needsImages, job.rejectedRouteIds);
    }
    let usedRouteIds = job.usedRouteIds;
    if (usedRouteIds.length === 0 && job.automaticRequests > 0 && routes.length > 0) {
      usedRouteIds = Array.from(
        { length: Math.min(job.automaticRequests, 12) },
        (_, index) => routes[Math.min(index, routes.length - 1)].id,
      );
    }
    const error = job.lastError ?? CANCELLED_MARKING;
    const failure: ScoreFailure = {
      code: error.code === "cancelled" ? "transient" : error.code ?? "unreadable",
      message: error.message,
    };
    return planNextScoreAttempt({
      routes,
      needsImages,
      state: { ...scoreStateFor(job), usedRouteIds },
      failure,
    });
  };

  const persistPendingBudget = async (job: ScoreJob) => {
    if (!job.attemptId) return true;
    const current = reviewAttemptRef.current;
    if (!current?.marking || current.id !== job.attemptId) return false;
    const pending = current.marking.pending.map(mark => mark.questionId === job.question.id ? pendingMarkFor(job) : mark);
    return savePendingAttempt({ ...current, marking: { pending } });
  };

  const persistPendingFailure = async (job: ScoreJob) => {
    if (!job.attemptId) return;
    const current = reviewAttemptRef.current;
    if (!current?.marking || current.id !== job.attemptId) return;
    const pending = current.marking.pending.map(mark => mark.questionId === job.question.id ? pendingMarkFor(job) : mark);
    await savePendingAttempt({ ...current, marking: { pending } });
  };

  const applyScoreResult = async (job: ScoreJob, result: ScoreResult) => {
    if (!job.attemptId) return true;
    const current = reviewAttemptRef.current;
    if (!current?.marking || current.id !== job.attemptId) return false;
    const pending = current.marking.pending.filter(mark => mark.questionId !== job.question.id);
    const withResult: TestAttempt = {
      ...current,
      scoreResults: [...current.scoreResults.filter(item => item.questionId !== job.question.id), result],
    };
    const updated = recomputeTestAttempt(withResult, pending);
    if (pending.length === 0) return completePendingAttempt(updated);
    return savePendingAttempt(updated);
  };

  const runScoreJob = async (job: ScoreJob, token: number) => {
    const routes = scoreRoutesFor(job);
    const needsImages = !!job.image;
    let step = nextScoreStep(job);
    while (token === scoreTokenRef.current) {
      job.passRejectedRouteIds = step.rejectRouteIds.filter(id => !job.rejectedRouteIds.includes(id));
      if (step.type === "stop") {
        job.state = "failed";
        job.next = step.next;
        job.error = step.failure.message;
        job.code = step.failure.code;
        job.lastError = { message: step.failure.message, code: step.failure.code };
        await persistPendingFailure(job);
        bumpScore();
        return;
      }
      if (job.automaticRequests >= MAX_SCORE_REQUESTS) {
        job.state = "failed";
        job.next = "manual";
        job.error = "Automatic marking used all 3 attempts.";
        job.lastError = { message: job.error, code: "unreadable" };
        await persistPendingFailure(job);
        bumpScore();
        return;
      }
      const controller = new AbortController();
      job.automaticRequests += 1;
      job.next = "auto";
      job.error = undefined;
      job.code = undefined;
      job.lastError = undefined;
      job.repaired = job.repaired || step.repair;
      if (job.attemptId) {
        const saved = await persistPendingBudget(job);
        if (token !== scoreTokenRef.current || scoreJobsRef.current.get(job.index) !== job) return;
        if (!saved) {
          job.automaticRequests = Math.max(0, job.automaticRequests - 1);
          job.state = "failed";
          job.next = "manual";
          job.error = "Couldn't save your marking progress. Try again.";
          bumpScore();
          return;
        }
      }
      job.usedRouteIds.push(step.route.id);
      job.state = "marking";
      job.error = undefined;
      job.code = undefined;
      job.controller = controller;
      bumpScore();
      let failure: PendingMarkError | null = null;
      let repairDetail: string | undefined;
      let result: ScoreResult | null = null;
      try {
        const scorer = onScoreItemRef.current;
        if (!scorer) throw new Error("Automatic scoring is unavailable for this answer.");
        const outcome = await scorer({
          question: job.question,
          answer: cloneTestAnswer(job.answer),
          ...(job.image ? { image: job.image } : {}),
          route: step.route,
          ...(step.repair ? { repair: { ...(job.repairDetail ? { detail: job.repairDetail } : {}) } } : {}),
          signal: controller.signal,
        });
        if (token !== scoreTokenRef.current || scoreJobsRef.current.get(job.index) !== job) return;
        if (outcome?.ok === true && outcome.score) result = outcome.score;
        else {
          failure = failureFromOutcome(outcome);
          if (outcome && !outcome.ok) repairDetail = outcome.repairDetail;
        }
      } catch (error) {
        if (token !== scoreTokenRef.current || scoreJobsRef.current.get(job.index) !== job) return;
        if (controller.signal.aborted) failure = CANCELLED_MARKING;
        else failure = failureFromError(error);
      }
      job.controller = undefined;
      if (result) {
        job.state = "marked";
        job.result = result;
        job.error = undefined;
        job.code = undefined;
        job.lastError = undefined;
        job.repairDetail = undefined;
        job.next = "auto";
        if (job.attemptId) {
          const applied = await applyScoreResult(job, result);
          if (token !== scoreTokenRef.current) return;
          if (!applied) {
            job.state = "failed";
            job.result = undefined;
            job.next = "manual";
            job.error = "Couldn't save this mark. Try again.";
            job.code = undefined;
            job.lastError = undefined;
            bumpScore();
            return;
          }
          if (job.attemptId) scoreJobsRef.current.delete(job.index);
        }
        bumpScore();
        return;
      }
      const failed = failure ?? { message: "The answer could not be marked. Try again.", code: "unreadable" as const };
      job.lastError = failed;
      job.error = failed.message;
      job.code = failed.code;
      job.repairDetail = failed.code === "unreadable" ? repairDetail : undefined;
      if (failed.code === "cancelled") {
        job.state = "failed";
        job.next = "auto";
        await persistPendingFailure(job);
        bumpScore();
        return;
      }
      if (failed.code === "unsupported") {
        const rejectedRoute = job.usedRouteIds.at(-1);
        if (rejectedRoute && !job.rejectedRouteIds.includes(rejectedRoute)) {
          job.rejectedRouteIds = [...job.rejectedRouteIds, rejectedRoute];
        }
      }
      const state = scoreStateFor(job);
      step = planNextScoreAttempt({
        routes,
        needsImages,
        state,
        failure: { code: failed.code ?? "unreadable", message: failed.message },
      });
      await persistPendingFailure(job);
    }
  };

  const runScoreQueue = () => {
    if (scorePumpRef.current || diagramActiveRef.current) return;
    scorePumpRef.current = true;
    const token = ++scoreTokenRef.current;
    const pump = async () => {
      try {
        while (token === scoreTokenRef.current) {
          const next = [...scoreJobsRef.current.values()]
            .filter(job => job.state === "queued")
            .sort((left, right) => left.priority - right.priority || left.index - right.index)[0];
          if (!next) break;
          await runScoreJob(next, token);
          if (token !== scoreTokenRef.current) return;
          bumpScore();
        }
      } finally {
        if (token === scoreTokenRef.current) {
          scorePumpRef.current = false;
          const hasQueued = [...scoreJobsRef.current.values()].some(job => job.state === "queued");
          if (mountedRef.current) {
            if (hasQueued && !diagramActiveRef.current) runScoreQueue();
            else if (!hasQueued) pumpDiagramQueue();
          }
        }
      }
    };
    void pump();
  };

  const markTransientDiagramFailure = (key: string) => {
    if (mountedRef.current) setRegenerationFailures(previous => ({ ...previous, [key]: true }));
  };

  const runDiagramJob = async (job: DiagramJob) => {
    const controller = new AbortController();
    job.controller = controller;
    job.state = "generating";
    diagramActiveRef.current = job;
    bumpDiagram();
    const signal = controller.signal;
    try {
      const generator = onGenerateReferenceDiagramRef.current;
      const attempt = reviewAttemptRef.current;
      if (!generator || !attempt || attempt.id !== job.attemptId) return;
      const route = referenceDiagramRoute(routesForQuestion(job.question));
      if (!route) return;
      const persistOutcome = async (diagram: ReferenceDiagram) => {
        const stored = await persistReferenceDiagram(job.attemptId, job.questionId, diagram, signal);
        if (signal.aborted) return;
        if (!stored) markTransientDiagramFailure(job.key);
      };
      const persistFailure = async (reason: ReferenceDiagramFailureReason) => {
        if (signal.aborted) return;
        const current = reviewAttemptRef.current;
        const existing = current?.id === job.attemptId ? current.referenceDiagrams?.[job.questionId] : undefined;
        const validExisting = existing?.status === "ready"
          && validateReferenceDiagram(existing.svg, { labelsRequired: resolveLabelsRequired(job.question) }).ok;
        if (validExisting) {
          markTransientDiagramFailure(job.key);
          return;
        }
        await persistOutcome({ status: "failed", reason, createdAt: Date.now() });
      };
      let outcome: ReferenceDiagramOutcome;
      try {
        outcome = await generator({ question: job.question, route, signal });
      } catch {
        if (!signal.aborted) await persistFailure("error");
        return;
      }
      if (signal.aborted) return;
      if (outcome.ok) {
        await persistOutcome(outcome.diagram);
        return;
      }
      if (outcome.reason === "cancelled") {
        markTransientDiagramFailure(job.key);
        return;
      }
      if (outcome.reason === "unavailable") {
        if (mountedRef.current) setDiagramUnavailable(previous => ({ ...previous, [job.key]: route.id }));
        return;
      }
      await persistFailure(outcome.reason);
    } finally {
      if (diagramActiveRef.current === job) {
        diagramActiveRef.current = null;
        diagramJobsRef.current.delete(job.key);
        bumpDiagram();
        if (mountedRef.current) {
          runScoreQueue();
          pumpDiagramQueue();
        }
      }
    }
  };

  const pumpDiagramQueue = () => {
    if (!mountedRef.current || diagramActiveRef.current) return;
    if ([...scoreJobsRef.current.values()].some(job => job.state === "queued" || job.state === "marking")) return;
    while (true) {
      const job = [...diagramJobsRef.current.values()].find(item => item.state === "waiting");
      if (!job) return;
      if (job.key !== openExplainKeyRef.current) {
        diagramJobsRef.current.delete(job.key);
        bumpDiagram();
        continue;
      }
      const attempt = reviewAttemptRef.current;
      if (!attempt || attempt.id !== job.attemptId) {
        diagramJobsRef.current.delete(job.key);
        bumpDiagram();
        continue;
      }
      if (!onGenerateReferenceDiagramRef.current || !referenceDiagramRoute(routesForQuestion(job.question))) {
        diagramJobsRef.current.delete(job.key);
        bumpDiagram();
        continue;
      }
      void runDiagramJob(job);
      return;
    }
  };

  const enqueueDiagramJob = (attemptId: string, question: ExamQuestion) => {
    if (!reviewAttemptRef.current || reviewAttemptRef.current.id !== attemptId) return;
    if (question.kind !== "drawing") return;
    const key = diagramKeyFor(attemptId, question.id);
    if (diagramJobsRef.current.has(key)) return;
    diagramJobsRef.current.set(key, {
      key, attemptId, questionId: question.id, question, state: "waiting",
    });
    if (mountedRef.current) {
      setRegenerationFailures(previous => {
        if (!(key in previous)) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      });
      setDiagramUnavailable(previous => {
        if (!(key in previous)) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      });
    }
    bumpDiagram();
    pumpDiagramQueue();
  };

  const openDiagramQuestion = openExplainQuestion && isExamQuestion(openExplainQuestion)
    && openExplainQuestion.kind === "drawing" ? openExplainQuestion : null;
  const openDiagramRoute = openDiagramQuestion ? referenceDiagramRoute(routesForQuestion(openDiagramQuestion)) : null;
  const openDiagramRouteSignature = openDiagramRoute
    ? `${openDiagramRoute.id}\u0000${openDiagramRoute.label ?? ""}\u0000${openDiagramRoute.model}\u0000${openDiagramRoute.provider}\u0000${openDiagramRoute.imageSupport}`
    : "";

  useEffect(() => {
    if (!referenceDiagramReady || !onGenerateReferenceDiagram || !reviewAttempt || !openDiagramQuestion || !openDiagramRoute) return;
    const key = diagramKeyFor(reviewAttempt.id, openDiagramQuestion.id);
    if (reviewAttempt.referenceDiagrams?.[openDiagramQuestion.id]) return;
    if (diagramJobsRef.current.has(key)) return;
    if (regenerationFailures[key]) return;
    if (diagramUnavailable[key] === openDiagramRoute.id) return;
    enqueueDiagramJob(reviewAttempt.id, openDiagramQuestion);
  }, [
    referenceDiagramReady, onGenerateReferenceDiagram, reviewAttempt?.id, reviewAttempt?.referenceDiagrams,
    openDiagramQuestion?.id, openDiagramRouteSignature, regenerationFailures, diagramUnavailable,
  ]);

  useEffect(() => {
    let changed = false;
    for (const [key, job] of diagramJobsRef.current) {
      if (job.state === "waiting" && key !== openExplainKeyRef.current) {
        diagramJobsRef.current.delete(key);
        changed = true;
      }
    }
    if (changed) bumpDiagram();
  }, [openExplainKey]);

  useEffect(() => {
    if (referenceDiagramReady) return;
    setDiagramUnavailable(previous => Object.keys(previous).length ? {} : previous);
  }, [referenceDiagramReady]);

  const pendingJobsForAttempt = (attempt: TestAttempt) => {
    const jobs = new Map<number, ScoreJob>();
    for (const mark of attempt.marking?.pending ?? []) {
      const index = attempt.questions.findIndex(question => question.id === mark.questionId);
      if (index < 0) continue;
      const candidate = scoreJobFor(index, attempt.answers[index] ?? null, attempt.questions, attempt.mode, attempt.examType);
      if (!candidate) continue;
      const state: ScoreJobState = mark.next === "auto" ? "queued" : "failed";
      jobs.set(index, {
        ...candidate,
        attemptId: attempt.id,
        state,
        automaticRequests: mark.automaticRequests,
        rejectedRouteIds: [...(mark.rejectedRoutes ?? [])],
        passRejectedRouteIds: [],
        lastError: mark.lastError,
        error: mark.lastError?.message,
        code: mark.lastError?.code,
        next: mark.next,
      });
    }
    return jobs;
  };

  const resumePendingAttempt = (attempt: TestAttempt) => {
    cancelScoring();
    storeReviewAttempt(attempt);
    scoreJobsRef.current = pendingJobsForAttempt(attempt);
    bumpScore();
    if ([...scoreJobsRef.current.values()].some(job => job.state === "queued")) runScoreQueue();
  };

  const openPendingAttempt = (attempt: TestAttempt) => {
    if (reviewAttemptRef.current?.id === attempt.id && !runningTestRef.current) {
      if (scoreJobsRef.current.size === 0) scoreJobsRef.current = pendingJobsForAttempt(attempt);
      bumpScore();
      if ([...scoreJobsRef.current.values()].some(job => job.state === "queued")) runScoreQueue();
      return;
    }
    resumePendingAttempt(attempt);
  };

  const readDocument = async () => {
    setBusy(true);
    setError("");
    try {
      const extracted = await documentText(pdf);
      if (!extracted.text.trim()) {
        setError("No searchable text was found. Run Recognize text on scanned pages, then try again.");
        return null;
      }
      return extracted;
    } catch {
      setError("Couldn't read text from this document. Try again or recognize scanned pages.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const generateTest = async (request: TestGenerationRequest = { mode, examType, count: quizLimit, pages: selectedPages }) => {
    if (!onGenerateTest) {
      setError("Ask AI must be available to generate a test.");
      return;
    }
    const count = clampQuestionCount(request.mode, request.examType, request.count);
    const run = generationRunRef.current + 1;
    generationRunRef.current = run;
    cancelledRunRef.current = 0;
    partialPaperRef.current = null;
    let startedFromPartial = false;
    setGenerating(true);
    const currentRun = () => generationRunRef.current === run;
    const cancelled = () => cancelledRunRef.current === run;
    const mergeQuestions = (incoming: ExamQuestion[]) => {
      if (!runningTestRef.current || !currentRun()) return;
      const canonical = incoming.map(canonicalizeExamQuestion);
      setRunningQuestions(current => {
        const existing = new Set(current.map(question => question.id));
        const additions = canonical.filter(question => !existing.has(question.id));
        return additions.length ? [...current, ...additions] : current;
      });
    };
    const applyPartial = (partial: ExamPaper | null) => {
      if (!currentRun() || cancelled() || !partial || partial.questions.length < MIN_START_QUESTIONS) return;
      const ready: ExamPaper = canonicalizeExamPaper({ ...partial, questions: partial.questions.slice(0, count) });
      partialPaperRef.current = ready;
      setMode(request.mode);
      setExamType(request.examType);
      setQuizLimit(count);
      queueSave(current => ({ ...current, paper: ready, quizLimit: count }));
      if (!startedFromPartial) {
        startedFromPartial = true;
        setGenerating(false);
      }
      mergeQuestions(ready.questions);
    };
    const stopWithPartial = () => {
      if (!currentRun()) return true;
      const partial = partialPaperRef.current;
      if (cancelled()) {
        setError(partial && partial.questions.length >= MIN_START_QUESTIONS
          ? `Generation cancelled after ${partial.questions.length} questions. You can still take this paper.`
          : "Generation cancelled.");
        return true;
      }
      if (!partial || partial.questions.length < MIN_START_QUESTIONS) return false;
      setError(`Generation stopped after ${partial.questions.length} questions. You can still take this paper.`);
      return true;
    };
    try {
      const paper = await onGenerateTest({
        mode: request.mode, examType: request.examType, count, pages: request.pages ?? selectedPages,
      }, applyPartial);
      if (!currentRun()) return;
      if (!paper) {
        if (stopWithPartial()) return;
        setError("Couldn't generate a paper. Try again.");
        return;
      }
      if (cancelled()) {
        stopWithPartial();
        return;
      }
      const ready = canonicalizeExamPaper(paper);
      queueSave(current => ({ ...current, paper: ready, quizLimit: count }));
      setError("");
      setMode(request.mode);
      setExamType(request.examType);
      setQuizLimit(count);
      if (runningTestRef.current) mergeQuestions(ready.questions);
      else resetTestState();
    } catch (error) {
      if (!currentRun() || stopWithPartial()) return;
      const detail = error instanceof Error ? error.message.trim() : typeof error === "string" ? error.trim() : "";
      setError(detail ? `Couldn't generate a paper: ${detail}` : "Couldn't generate a paper. Try again.");
    } finally {
      if (currentRun()) setGenerating(false);
    }
  };
  const cancelGeneration = () => {
    if (!generationRunRef.current) return;
    cancelledRunRef.current = generationRunRef.current;
    onCancelGeneration?.();
  };

  const generateFlashcards = async () => {
    const extracted = await readDocument();
    if (!extracted) return;
    const flashcards = buildFlashcards(extracted.text, 24, study?.summaries[summaryIndex]?.lines ?? []);
    if (!flashcards.length) {
      setError("There isn't enough readable text to make flashcards. Recognize more pages or open a text-based PDF.");
      return;
    }
    await save(current => ({ ...current, flashcards }));
    setReviewQueue(flashcards);
    setReviewTotal(flashcards.length);
    setFlipped(false);
  };

  const generateSummary = async (target?: SummarySection) => {
    const extracted = await readDocument();
    if (!extracted) return;
    if (!target) {
      const summaries = buildSummarySections(extracted.text, pdf.numPages);
      if (!summaries.some(section => section.lines.length)) {
        setError("There isn't enough readable text to summarize. Recognize more pages or open a text-based PDF.");
        return;
      }
      setSummaryIndex(0);
      await save(current => ({ ...current, summaries, summaryIndex: 0 }));
      return;
    }
    const next: SummarySection = {
      ...target,
      lines: buildSectionSummary(extracted.text, target.startPage, target.endPage, 2, target.variant + 1),
      updatedAt: Date.now(),
      variant: target.variant + 1,
    };
    await save(current => ({
      ...current,
      summaries: current.summaries.map(section => section.id === target.id ? next : section),
      summaryIndex: current.summaries.findIndex(section => section.id === target.id),
    }));
  };

  const moveSummary = (delta: number) => {
    if (!study) return;
    const next = Math.min(Math.max(0, summaryIndex + delta), Math.max(0, study.summaries.length - 1));
    if (next === summaryIndex) return;
    setSummaryIndex(next);
    void save(current => ({ ...current, summaryIndex: next }));
  };

  useEffect(() => {
    legacyRebuilt.current = false;
  }, [docId]);

  useEffect(() => {
    if (tab !== "summary" || !study || busy || legacyRebuilt.current) return;
    if (!study.summaries.some(section => section.updatedAt === 0)) return;
    legacyRebuilt.current = true;
    void generateSummary();
  }, [tab, study, busy]);

  const lastGeneration = useRef(0);
  useEffect(() => {
    if (!generationRequest || generationRequest.id === lastGeneration.current) return;
    lastGeneration.current = generationRequest.id;
    if (generationRequest.tab === "flashcards") void generateFlashcards();
    if (generationRequest.tab === "quiz") void generateTest({ mode: "quiz", examType: "basic", count: generationRequest.count ?? quizLimit, pages: generationRequest.pages ?? selectedPages });
    if (generationRequest.tab === "exam") void generateTest({ mode: "exam", examType: generationRequest.examType ?? "standard", count: generationRequest.count ?? quizLimit, pages: generationRequest.pages ?? selectedPages });
  }, [generationRequest?.id]);

  const startTest = (nextQuestions = questions, paperId = activePaper?.id, targetAttemptId?: string) => {
    if (!nextQuestions.length) return;
    cancelScoring();
    const canonicalQuestions = nextQuestions.map(question => isExamQuestion(question)
      ? canonicalizeExamQuestion(question) : question);
    const now = Date.now();
    const suggested = suggestedTestDurationSeconds(canonicalQuestions) * 1000;
    const minutes = Math.max(1, Math.ceil(suggested / 60_000));
    testTimer.current = createActiveTimer(now);
    runningQuestionsRef.current = canonicalQuestions;
    runningPaperIdRef.current = paperId;
    runningAttemptIdRef.current = targetAttemptId ?? existingAttemptIdFor(
      canonicalQuestions, paperId, modeRef.current, examTypeRef.current,
    );
    setRunningQuestions(canonicalQuestions);
    setRunningPaperId(paperId);
    setAnswers([]);
    setAnswer(null);
    setQuestionIndex(0);
    setReviewing(false);
    storeReviewAttempt(null);
    setExplainIndex(null); setHintOpen(false);
    setImageAnswer(null);
    setTimerSuggestedMs(suggested);
    setTimerMinutesState(minutes);
    setTimerRemainingMs(suggested);
    setTimerEndAt(now + suggested);
    runningTestRef.current = true;
    setRunningTest(true);
    void persistActiveTest(activeSession(now, {
      questions: canonicalQuestions,
      answers: [],
      questionIndex: 0,
      paperId,
      timer: {
        remainingMs: suggested,
        endAt: now + suggested,
        suggestedMs: suggested,
        minutes,
        elapsedMs: 0,
      },
    }));
  };

  const recordAnswer = (value: TestAnswerValue) => {
    const next = [...answers];
    while (next.length <= questionIndex) next.push(null);
    next[questionIndex] = value;
    setAnswer(value);
    setAnswers(next);
    if (runningTestRef.current) {
      void persistActiveTest(activeSession(Date.now(), { answers: next }));
    }
  };

  const typedAnswer = typeof answer === "string" ? answer
    : answer && typeof answer === "object" && "text" in answer ? answer.text ?? "" : "";

  const chooseAnswer = (value: TestAnswerValue) => {
    if (answer !== null || !runningQuestions.length) return;
    recordAnswer(value);
  };

  const chooseImage = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      setImageAnswer(dataUrl);
      recordAnswer({ dataUrl, text: typedAnswer });
    };
    reader.readAsDataURL(file);
  };

  const applyDrawing = (dataUrl: string | null) => {
    if (!dataUrl) {
      setImageAnswer(null);
      recordAnswer(null);
      return;
    }
    setImageAnswer(dataUrl);
    recordAnswer({ dataUrl, text: typedAnswer });
  };

  const canContinue = answer !== null && (typeof answer !== "string" || answer.trim().length > 0);

  const finishTest = async () => {
    const running = runningQuestionsRef.current;
    if (!running.length || finishingRef.current) return;
    finishingRef.current = true;
    setFinishing(true);
    const completedAt = Date.now();
    accrueActiveTime(testTimer.current, completedAt,
      timerEndAt !== null && document.visibilityState === "visible" && document.hasFocus());
    const durationMs = testTimer.current.totalMs;
    const snapshot = Array.from({ length: running.length }, (_, index) => cloneTestAnswer(answers[index] ?? null));
    const previous = scoreJobsRef.current;
    scoreTokenRef.current += 1;
    for (const job of previous.values()) job.controller?.abort();
    scorePumpRef.current = false;
    const attemptId = runningAttemptIdRef.current ?? crypto.randomUUID();
    const pendingJobs = new Map<number, ScoreJob>();
    const pendingMarks: PendingMark[] = [];
    const scoreResults: ScoreResult[] = [];
    for (let index = 0; index < running.length; index++) {
      const candidate = scoreJobFor(index, snapshot[index], running, modeRef.current, examTypeRef.current);
      if (!candidate) continue;
      const existing = previous.get(index);
      if (existing && jobMatches(existing, candidate)) {
        if (existing.state === "marked" && existing.result) {
          scoreResults.push(existing.result);
          continue;
        }
        const job: ScoreJob = {
          ...existing,
          attemptId,
          controller: undefined,
          result: undefined,
          error: existing.error,
        };
        if (existing.state === "queued") {
          job.state = "queued";
        } else if (existing.state === "marking") {
          job.automaticRequests = Math.max(1, existing.automaticRequests);
          job.lastError = CANCELLED_MARKING;
          job.next = job.automaticRequests >= MAX_SCORE_REQUESTS ? "manual" : "auto";
          job.state = job.next === "auto" ? "queued" : "failed";
          job.error = CANCELLED_MARKING.message;
          job.code = "cancelled";
        } else {
          job.state = existing.next === "auto" ? "queued" : "failed";
          job.error = existing.lastError?.message ?? existing.error;
          job.code = existing.lastError?.code ?? existing.code;
        }
        pendingJobs.set(index, job);
        pendingMarks.push(pendingMarkFor(job));
      } else {
        const job: ScoreJob = { ...candidate, attemptId };
        pendingJobs.set(index, job);
        pendingMarks.push(pendingMarkFor(job));
      }
    }
    const base: TestAttempt = {
      id: attemptId,
      mode: modeRef.current,
      examType: examTypeRef.current,
      paperId: runningPaperIdRef.current,
      questions: running,
      answers: snapshot.map(cloneTestAnswer),
      correct: 0,
      total: 0,
      completedAt,
      durationMs,
      criterionScores: [],
      scoreResults,
      modelAssisted: false,
      imageScoringCount: 0,
      sectionScores: {},
    };
    const attempt = normalizeTestAttempt(recomputeTestAttempt(base, pendingMarks.length ? pendingMarks : undefined));
    const saved = await save(current => ({ ...appendQuizAttempt(current, attempt), activeTest: null }));
    if (!saved) {
      for (const job of previous.values()) {
        if (job.state === "queued" || job.state === "marking") {
          job.state = "failed";
          job.next = "auto";
          job.lastError = CANCELLED_MARKING;
          job.error = CANCELLED_MARKING.message;
          job.code = "cancelled";
          job.controller = undefined;
          job.result = undefined;
        }
      }
      scoreJobsRef.current = previous;
      scorePumpRef.current = false;
      finishingRef.current = false;
      if (mountedRef.current) setFinishing(false);
      bumpScore();
      return;
    }
    finishingRef.current = false;
    runningTestRef.current = false;
    runningAttemptIdRef.current = undefined;
    storeReviewAttempt(attempt);
    scoreJobsRef.current = pendingJobs;
    if (mountedRef.current) {
      setRunningTest(false);
      setReviewing(false);
      setAnswers(attempt.answers);
      setQuestionIndex(0);
      setAnswer(attempt.answers[0] ?? null);
      setImageAnswer(null);
      setTimerEndAt(null);
      setTimerRemainingMs(0);
      setExplainIndex(null);
      setHintOpen(false);
      setConfirmCancel(false);
      setFinishing(false);
    }
    bumpScore();
    if (pendingMarks.length) {
      runScoreQueue();
    } else {
      recordAttemptActivity(attempt);
    }
  };

  const retryPendingQuestion = (questionId: string) => {
    const attempt = reviewAttemptRef.current;
    if (!attempt?.marking) return;
    const index = attempt.questions.findIndex(question => question.id === questionId);
    if (index < 0) return;
    let job = scoreJobsRef.current.get(index);
    if (!job || job.attemptId !== attempt.id) {
      const candidate = scoreJobFor(index, attempt.answers[index] ?? null, attempt.questions, attempt.mode, attempt.examType);
      if (!candidate) return;
      job = { ...candidate, attemptId: attempt.id, state: "failed" };
      scoreJobsRef.current.set(index, job);
    }
    if (job.state === "marking" || job.state === "queued") return;
    job.automaticRequests = 0;
    job.repaired = false;
    job.usedRouteIds = [];
    job.passRejectedRouteIds = [];
    job.lastError = undefined;
    job.error = undefined;
    job.code = undefined;
    job.result = undefined;
    job.next = "auto";
    job.state = "queued";
    job.priority = -1_000_000 + retryOrderRef.current++;
    bumpScore();
    runScoreQueue();
  };

  const markInBackground = (index: number, value: TestAnswerValue) => {
    const candidate = scoreJobFor(index, value);
    if (!candidate) return;
    const existing = scoreJobsRef.current.get(index);
    if (existing && jobMatches(existing, candidate)) return;
    existing?.controller?.abort();
    scoreJobsRef.current.set(index, candidate);
    runScoreQueue();
  };

  const advanceTest = () => {
    if (!canContinue) return;
    if (questionIndex + 1 < runningQuestions.length) {
      markInBackground(questionIndex, answer);
      const nextIndex = questionIndex + 1;
      setQuestionIndex(nextIndex);
      setAnswer(null);
      setImageAnswer(null);
      setExplainIndex(null);
      setHintOpen(false);
      if (runningTestRef.current) {
        void persistActiveTest(activeSession(Date.now(), { questionIndex: nextIndex }));
      }
      return;
    }
    finishTest();
  };

  const reviewHistory = (attempt: TestAttempt) => {
    setMode(attempt.mode);
    setExamType(attempt.examType);
    setAnswers(attempt.answers);
    setQuestionIndex(0);
    setReviewing(true);
    setRunningTest(false);
    setExplainIndex(null); setHintOpen(false);
    setImageAnswer(null);
    if (attempt.marking) openPendingAttempt(attempt);
    else {
      cancelScoring();
      storeReviewAttempt(attempt);
    }
  };

  const selectHistory = (attempt: TestAttempt) => {
    setMode(attempt.mode);
    setExamType(attempt.examType);
    setRunningTest(false);
    setReviewing(false);
    setExplainIndex(null); setHintOpen(false);
    setInlineHelp(null);
    if (attempt.marking) openPendingAttempt(attempt);
    else {
      cancelScoring();
      storeReviewAttempt(attempt);
    }
  };

  const deleteAttempt = (id: string) => {
    if (reviewAttemptRef.current?.id === id) {
      cancelScoring();
      storeReviewAttempt(null);
      setReviewing(false);
      setExplainIndex(null); setHintOpen(false);
    }
    void save(current => {
      const removed = current.quizHistory.find(attempt => attempt.id === id);
      return {
        ...current,
        quizHistory: current.quizHistory.filter(attempt => attempt.id !== id),
        quizAttempts: removed && !removed.marking
          ? Math.max(0, current.quizAttempts - 1) : current.quizAttempts,
      };
    });
  };

  const retakeAttempt = (attempt: TestAttempt) => startTest(attempt.questions, attempt.paperId, attempt.id);

  const reveal = (page: number, text: string) => {
    onGoToPage(page);
    window.dispatchEvent(new CustomEvent("margin:reveal-text", { detail: { page, text } }));
  };

  const inlineHelpFor = (question: StudyQuestion | ExamQuestion, index: number, questionCount: number) => {
    const reviewed = reviewing && reviewAttempt ? reviewAttempt : null;
    let paper: ExamPaper | null = null;
    if (reviewed) {
      paper = paperFromAttempt(reviewed, docId);
    } else if (activePaper) {
      paper = activePaper;
    } else {
      const examQuestions = (runningTest ? runningQuestions : questions)
        .filter((item): item is ExamQuestion => isExamQuestion(item));
      if (examQuestions.length) {
        paper = {
          id: `quiz-${docId}`,
          mode,
          examType,
          title: labels.mode,
          instructions: "",
          questions: examQuestions,
          totalMarks: examQuestions.reduce((sum, item) => sum + markOf(item), 0),
          blueprint: {},
          generatedAt: Date.now(),
          model: "",
          reviewNotes: [],
        };
      }
    }
    return buildTestHelpRequest({
      question,
      index,
      questionCount,
      mode: reviewed?.mode ?? mode,
      examType: reviewed?.examType ?? examType,
      answer: reviewed ? reviewed.answers[index] ?? null : index === questionIndex ? answer : answers[index] ?? null,
      paper,
      attempt: reviewed,
    });
  };

  const markCard = (remembered: boolean) => {
    if (!study?.flashcards.length) return;
    const card = reviewQueue[0];
    if (!card) return;
    const intervalDays = remembered ? Math.max(1, card.intervalDays ? Math.round(card.intervalDays * 2.5) : 1) : 0;
    const now = Date.now();
    accrueActiveTime(cardTimer.current, now,
      document.visibilityState === "visible" && document.hasFocus());
    const durationMs = cardTimer.current.totalMs;
    const nextCard: typeof card = {
      ...card,
      intervalDays,
      dueAt: now + (remembered ? intervalDays * 86_400_000 : 3_600_000),
      reviews: (card.reviews ?? 0) + 1,
      lastReviewedAt: now,
    };
    void save(current => ({
      ...current,
      flashcards: current.flashcards.map(item => item.id === card.id ? nextCard : item),
    }));
    if (persist) void recordStudyActivity({
      kind: "flashcard",
      docId,
      at: now,
      durationMs,
      remembered,
    }).catch(() => setError("Card progress was saved, but its study activity couldn't be recorded."));
    setReviewQueue(queue => queue.filter(item => item.id !== card.id));
    setFlipped(false);
  };

  if (!study) {
    return (
      <div className="study-tools-loading" role={error ? "alert" : "status"}>
        {error || "Loading study materials…"}
      </div>
    );
  }

  const displayProgress = generationProgress === null ? null : Math.min(95, Math.max(
    generationProgress, Math.round((questions.length / Math.max(1, quizLimit)) * 100)));
  const actionButton = (label: string, action: () => void) => generating || displayProgress !== null ? (
    <button className="study-generate study-cancel-generate" onClick={cancelGeneration}>
      {displayProgress !== null ? `Cancel ${displayProgress}%` : "Cancel"}
    </button>
  ) : (
    <button className="study-generate" disabled={busy || generating || displayProgress !== null} onClick={action}>
      {busy ? "Reading document." : label}
    </button>
  );

  const setupControls = (
    <div className="study-test-setup">
      <label className="study-quiz-limit">
        Questions
        <input type="number" min={1} max={30} value={quizLimit}
          aria-label="Number of questions"
          onChange={event => { setQuizLimit(clampQuestionCount(mode, examType, Number(event.target.value))); }} />
      </label>
      <label className="study-quiz-limit">
        From
        <input type="number" min={1} max={pdf.numPages} value={pageFrom} placeholder="1" aria-label="From page"
          onChange={event => setPageFrom(event.target.value)} />
      </label>
      <label className="study-quiz-limit">
        To
        <input type="number" min={1} max={pdf.numPages} value={pageTo} placeholder={String(pdf.numPages)} aria-label="To page"
          onChange={event => setPageTo(event.target.value)} />
      </label>
      <button type="button" className="link small" onClick={() => { setPageFrom(""); setPageTo(""); }}>all</button>
    </div>
  );

  const attempts = filterTestAttempts(study.quizHistory, mode, examType);
  const completedAttempts = attempts.filter(attempt => !attempt.marking);
  const markingAttempts = attempts.filter(attempt => attempt.marking);
  const historyList = attempts.length > 0 ? (
    <div className="study-quiz-history">
      <div className="study-quiz-history-head">
        <strong>{labels.past}</strong>
        <small>{completedAttempts.length} taken{markingAttempts.length ? ` · ${markingAttempts.length} marking` : ""}</small>
      </div>
      {attempts.map(attempt => (
        <div className={`study-quiz-history-row${reviewAttempt?.id === attempt.id ? " selected" : ""}`} key={attempt.id}>
          <button type="button" className="study-quiz-history-select" aria-pressed={reviewAttempt?.id === attempt.id}
            onClick={() => selectHistory(attempt)}>
            {attempt.marking ? (
              <>
                <strong>Marking</strong>
                <small>{attempt.marking.pending.length} still marking · {new Date(attempt.completedAt).toLocaleDateString()} · {Math.max(1, Math.round(attempt.durationMs / 1000))}s</small>
              </>
            ) : (
              <>
                <strong>{attempt.correct} of {attempt.total} marks</strong>
                <small>{new Date(attempt.completedAt).toLocaleDateString()} · {Math.max(1, Math.round(attempt.durationMs / 1000))}s</small>
              </>
            )}
          </button>
          <div className="study-quiz-history-actions">
            <button className="link small" onClick={() => reviewHistory(attempt)}>Review</button>
            <button className="link small" onClick={() => retakeAttempt(attempt)}>Retake</button>
            <button className="link small" onClick={() => deleteAttempt(attempt.id)}>Delete</button>
          </div>
        </div>
      ))}
    </div>
  ) : null;

  const insightsPanel = insights ? (
    <div className="study-insights">
      <strong>{labels.insights}</strong>
      <div className="study-insight-grid">
        {mode === "exam" ? (
          <>
            <span>Exam accuracy <strong>{insights.examAccuracy === null ? "—" : `${insights.examAccuracy}%`}</strong></span>
            <span>Entrance <strong>{insights.examByType.basic.accuracy === null ? "—" : `${insights.examByType.basic.accuracy}%`}</strong></span>
            <span>Standard <strong>{insights.examByType.standard.accuracy === null ? "—" : `${insights.examByType.standard.accuracy}%`}</strong></span>
            <span>Image-scored <strong>{insights.imageScoringCount}</strong></span>
          </>
        ) : (
          <>
            <span>Quiz accuracy <strong>{insights.quizAccuracy === null ? "—" : `${insights.quizAccuracy}%`}</strong></span>
            <span>Quizzes taken <strong>{insights.quizAttempts}</strong></span>
            <span>Overall accuracy <strong>{insights.testAccuracy === null ? "—" : `${insights.testAccuracy}%`}</strong></span>
            <span>Image-scored <strong>{insights.imageScoringCount}</strong></span>
          </>
        )}
      </div>
    </div>
  ) : null;

  const cancelConfirmPanel = confirmCancel ? createPortal(
    <Modal title={`${labels.cancel}?`} onClose={() => setConfirmCancel(false)}>
      <div className="password-form">
        <p>Your answers will be discarded and no result will be recorded.</p>
        <div className="form-actions">
          <button className="btn ghost" onClick={() => setConfirmCancel(false)}>Keep working</button>
          <button className="btn primary" onClick={resetTestState}>Yes, {labels.cancel}</button>
        </div>
      </div>
    </Modal>, document.body) : null;

  const visibleQuestions = reviewing && reviewAttempt ? reviewQuestions : runningTest ? runningQuestions : questions;
  const explanationFor = (index: number) => {
    if (explainIndex !== index) return null;
    const question = visibleQuestions[index];
    if (!question) return null;
    const detail = explainFor(question, reviewAttempt?.scoreResults.find(result => result.questionId === question.id));
    const helpOpen = inlineHelp?.location === "explanation" && inlineHelp.index === index;
    const diagramQuestion = reviewing && isExamQuestion(question) && question.kind === "drawing" ? question : null;
    const diagramKey = reviewAttempt && diagramQuestion ? diagramKeyFor(reviewAttempt.id, diagramQuestion.id) : "";
    const diagramJob = diagramKey ? diagramJobsRef.current.get(diagramKey) : undefined;
    const diagramEntry = diagramQuestion && reviewAttempt
      ? reviewAttempt.referenceDiagrams?.[diagramQuestion.id] : undefined;
    const diagramRoute = diagramQuestion ? referenceDiagramRoute(routesForQuestion(diagramQuestion)) : null;
    return (
      <>
        <div className="study-explain" role="status">
          <strong>Explain — page {detail.page}</strong>
          {detail.lead && <p className="study-answer-lead">{detail.lead}</p>}
          {detail.explanation && (
            <p className="study-explain-text">
              {detail.lead && <><strong>Explanation:</strong> </>}{detail.explanation}
            </p>
          )}
          <div className="study-explain-actions">
            <button className="link small" onClick={() => reveal(detail.page, detail.answer)}>
              <Icon name="file" size={13} /> page {detail.page}
            </button>
            <button className="link small" onClick={() => setInlineHelp({ location: "explanation", index })}>
              <Icon name="sparkle" size={13} /> Ask AI
            </button>
          </div>
        </div>
        {diagramQuestion && diagramKey && onGenerateReferenceDiagram && (
          <ReferenceDiagramSection
            question={diagramQuestion}
            job={diagramJob}
            entry={diagramEntry}
            regenerationFailure={!!regenerationFailures[diagramKey]}
            unavailable={!!diagramRoute && diagramUnavailable[diagramKey] === diagramRoute.id}
            referenceDiagramReady={referenceDiagramReady}
            hasRoute={!!diagramRoute}
            onGenerate={() => enqueueDiagramJob(reviewAttempt?.id ?? "", diagramQuestion)}
            onOpenModels={onOpenModels}
          />
        )}
        {helpOpen && (
          <InlineTestHelp
            key={`explanation-${question.id}-${index}`}
            request={inlineHelpFor(question, index, visibleQuestions.length)}
            onClose={() => setInlineHelp(null)}
          />
        )}
      </>
    );
  };

  const currentQuestion = visibleQuestions[questionIndex];
  const currentFeedback = currentQuestion && answer !== null ? explainFor(currentQuestion) : null;
  const examQuestion = currentQuestion && isExamQuestion(currentQuestion) ? currentQuestion : null;
  const currentNeedsImage = currentQuestion ? acceptsImageAnswer(currentQuestion, mode, examType) : false;
  const hintText = currentQuestion ? clueForQuestion(currentQuestion) : "";
  const revealText = currentQuestion ? (examQuestion ? examQuestion.source : (currentQuestion as StudyQuestion).explanation).trim() : "";
  const scoreJobs = [...scoreJobsRef.current.values()];
  const activeScoreJobs = runningTest ? scoreJobs : [];
  const backgroundMarking = activeScoreJobs.some(job => job.state === "queued" || job.state === "marking");
  const backgroundFailed = activeScoreJobs.find(job => job.state === "failed");
  const pendingMarks = reviewAttempt?.marking?.pending ?? [];
  const pendingMarkCount = pendingMarks.length;
  const pendingJobFor = (questionId: string) => scoreJobs.find(job => job.question.id === questionId);
  const pendingMarkState = (questionId: string) => {
    const mark = pendingMarks.find(item => item.questionId === questionId);
    if (!mark) return null;
    const job = pendingJobFor(questionId);
    if (!job || job.state === "queued" || job.state === "marking") {
      return {
        status: (job?.automaticRequests ?? mark.automaticRequests) > 1 ? "Retrying..." : "Marking...",
        error: "",
        failed: false,
      };
    }
    return {
      status: "Retry marking",
      error: job.error ?? mark.lastError?.message ?? "Couldn't mark this answer.",
      failed: true,
    };
  };

  return (
    <div className="study-tools" aria-label="Test study tools">
      {tab === "quiz" && (
        <section className="study-tool-content">
          <div className="study-tool-title">
            {runningTest && !reviewing ? (
              !finishing ? (
                <div className="study-test-timer" role="group" aria-label="Test timer">
                  <span className="study-timer-time" role="timer"
                    aria-label={`${Math.floor(timerRemainingMs / 60_000)} minutes ${Math.floor((timerRemainingMs % 60_000) / 1000)} seconds remaining`}>
                    {String(Math.floor(timerRemainingMs / 60_000)).padStart(2, "0")}:{String(Math.floor((timerRemainingMs % 60_000) / 1000)).padStart(2, "0")}
                  </span>
                  <label className="study-timer-minutes">
                    min
                    <input type="number" min={1} max={180} value={timerMinutes} aria-label="Timer minutes"
                      onChange={event => setTimerMinutes(Number(event.target.value))} />
                  </label>
                  <button className="study-timer-control" onClick={toggleTimer}
                    aria-label={timerEndAt === null ? "Resume timer" : "Pause timer"}
                    title={timerEndAt === null ? "Resume timer" : "Pause timer"}>
                    <Icon name={timerEndAt === null ? "play" : "pause"} size={14} />
                  </button>
                  <button className="study-timer-control" onClick={resetTimer} aria-label="Reset timer" title="Reset timer">
                    <Icon name="rotate" size={14} />
                  </button>
                </div>
              ) : null
            ) : (
              <div className="study-mode-toggle" role="group" aria-label="Test mode">
                <button aria-pressed={mode === "quiz"} className={mode === "quiz" ? "active" : ""}
                  onClick={() => { resetTestState(); setMode("quiz"); }}>Practice quiz</button>
                <button aria-pressed={mode === "exam"} className={mode === "exam" ? "active" : ""}
                  onClick={() => { resetTestState(); setMode("exam"); }}>Practice examination</button>
              </div>
            )}
            {runningTest && !reviewing && !finishing && (
              <>
                <button className="link small study-end-button" aria-label={labels.end}
                  onClick={finishTest}>{labels.end}</button>
                <button className="link small study-cancel-button" aria-label={labels.cancel}
                  onClick={() => setConfirmCancel(true)}>{labels.cancel}</button>
              </>
            )}
          </div>
          {runningTest && !reviewing && (
            <div className="study-test-title" role="heading" aria-level={3}>{activePaper?.title ?? labels.mode}</div>
          )}
          {!runningTest && mode === "exam" && (
            <div className="study-mode-row">
              <div className="study-mode-toggle" role="group" aria-label="Examination type">
                <button aria-pressed={examType === "basic"} className={examType === "basic" ? "active" : ""}
                  onClick={() => { resetTestState(); setExamType("basic"); }}>Entrance (basic)</button>
                <button aria-pressed={examType === "standard"} className={examType === "standard" ? "active" : ""}
                  onClick={() => { resetTestState(); setExamType("standard"); }}>Standard</button>
              </div>
            </div>
          )}
          {displayProgress !== null && displayProgress < 100 ? (
            <p className="study-generating" role="status">
              Generating your {mode === "exam" ? "examination" : "quiz"}: {displayProgress}%.
              {questions.length >= MIN_START_QUESTIONS && " You can start now; more questions are still being written."}
            </p>
          ) : generating ? (
            <p className="study-generating" role="status">Generating your {mode === "exam" ? "examination" : "quiz"}…</p>
          ) : null}
          {runningTest && finishing ? (
            <p className="study-score-status" role="status">Saving your answers...</p>
          ) : runningTest && currentQuestion ? (
            <div className="study-quiz">
              <div className="study-quiz-progress">Question {questionIndex + 1} of {visibleQuestions.length}
                {examQuestion && <span> · {examQuestion.marks} mark{examQuestion.marks === 1 ? "" : "s"}</span>}</div>
              {backgroundMarking ? (
                <p className="study-score-status" role="status">Marking your answer...</p>
              ) : backgroundFailed ? (
                <p className="study-score-status study-score-status-error" role="status">
                  Couldn't mark question {backgroundFailed.index + 1}. You can retry it after you finish.
                </p>
              ) : null}
              <p className="study-question">{currentQuestion.prompt}</p>
              {examQuestion?.kind === "drawing" && resolveLabelsRequired(examQuestion) && (
                <p className="study-label-instruction">Label your drawing clearly.</p>
              )}
              {hintText && (
                <div className="study-hint">
                  <button className="link small" aria-expanded={hintOpen} onClick={() => setHintOpen(value => !value)}>
                    Hint
                  </button>
                  {hintOpen && (
                    <>
                      <p className="study-hint-text">{hintText}</p>
                      <button type="button" className="link small study-hint-page" onClick={() => reveal(currentQuestion.page, revealText || hintText)}>
                        See P{currentQuestion.page}.
                      </button>
                    </>
                  )}
                </div>
              )}
              {!examQuestion || examQuestion.kind === "mcq" ? (
                <div className="study-choices" role="group" aria-label="Answer choices">
                  {(!examQuestion ? (currentQuestion as StudyQuestion).choices : examQuestion.options ?? []).map((choice: string, index: number) => {
                    const correctIndex = !examQuestion ? currentQuestion!.answer : resolvedMcqCorrectIndex(examQuestion);
                    const selected = answer === index;
                    const correct = answer !== null && index === correctIndex;
                    const wrong = selected && answer !== null && !correct;
                    return <button key={`${currentQuestion.id}-${index}`} className={correct ? "correct" : wrong ? "wrong" : ""}
                      disabled={answer !== null} onClick={() => chooseAnswer(index)}>
                      <span>{String.fromCharCode(65 + index)}</span>{choice}
                    </button>;
                  })}
                </div>
              ) : examQuestion.kind === "truefalse" ? (
                <div className="study-choices" role="group" aria-label="Answer choices">
                  {[true, false].map(value => {
                    const correct = answer !== null && examQuestion.correctBoolean !== undefined && value === examQuestion.correctBoolean;
                    const wrong = answer !== null && answer === value && value !== examQuestion.correctBoolean;
                    return <button key={String(value)} disabled={answer !== null}
                      className={correct ? "correct" : wrong ? "wrong" : ""}
                      onClick={() => chooseAnswer(value)}>{value ? "True" : "False"}</button>;
                  })}
                </div>
              ) : (
                <div className="study-written-answer">
                  {examQuestion.kind === "drawing" ? (
                    <>
                      <textarea aria-label={`Notes for drawing question ${questionIndex + 1}`} rows={3}
                        value={typedAnswer} placeholder="Optional notes about your drawing…"
                        onChange={event => imageAnswer
                          ? recordAnswer({ dataUrl: imageAnswer, text: event.target.value })
                          : recordAnswer(event.target.value)} />
                      <DrawingPad value={imageAnswer} onChange={applyDrawing} />
                      {!imageScoringSupported && (
                        <p className="study-image-notice">Image scoring needs a vision-capable model, local or online. You can still submit notes with your drawing.</p>
                      )}
                      {!currentNeedsImage && (
                        <p className="study-image-notice">Drawing items need Standard examination mode to accept an image.</p>
                      )}
                    </>
                  ) : (
                    <>
                      {(examQuestion.kind === "theory" || examQuestion.kind === "essay" || examQuestion.kind === "objective") && (
                        <textarea aria-label={`Answer for question ${questionIndex + 1}`} rows={examQuestion.kind === "essay" ? 8 : 4}
                          value={typedAnswer} placeholder="Type your answer…"
                          onChange={event => imageAnswer
                            ? recordAnswer({ dataUrl: imageAnswer, text: event.target.value })
                            : recordAnswer(event.target.value)} />
                      )}
                      {currentNeedsImage && (
                        <div className="study-image-answer">
                          <label>Upload or draw an image answer
                            <input type="file" accept="image/*" aria-label="Upload image answer"
                              onChange={event => chooseImage(event.target.files?.[0])} />
                          </label>
                          {!imageScoringSupported && (
                            <p className="study-image-notice">Image scoring needs a vision-capable model, local or online. You can still submit a typed answer.</p>
                          )}
                          {imageAnswer && <img className="study-image-preview" src={imageAnswer} alt="Your answer" />}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
              {answer !== null && (
                <>
                  <div className={`study-feedback ${!isObjectiveQuestion(currentQuestion) ? "" : scoreObjective(currentQuestion, answer) ? "correct" : "wrong"}`} role="status">
                    {currentFeedback?.lead && <p className="study-answer-lead">{currentFeedback.lead}</p>}
                    {!isObjectiveQuestion(currentQuestion) ? (
                      <p>Answer recorded. Written and drawing items are marked as you move on.</p>
                    ) : currentFeedback && currentFeedback.explanation ? (
                      <p>
                        {currentFeedback.lead && <><strong>Explanation:</strong> </>}{currentFeedback.explanation}
                      </p>
                    ) : null}
                    <div className="study-feedback-actions">
                      <button className="link small" onClick={() => setInlineHelp({ location: "feedback", index: questionIndex })}>
                        <Icon name="sparkle" size={13} /> Ask AI
                      </button>
                      <button className={`btn primary study-next-button${questionIndex + 1 < visibleQuestions.length ? " study-next-compact" : ""}`} onClick={advanceTest}>
                        {questionIndex + 1 === visibleQuestions.length
                          ? (mode === "exam" ? "Finish examination" : "Finish quiz") : "Next"}
                      </button>
                    </div>
                  </div>
                  {inlineHelp?.location === "feedback" && inlineHelp.index === questionIndex && (
                    <InlineTestHelp
                      key={`feedback-${currentQuestion.id}-${questionIndex}`}
                      request={inlineHelpFor(currentQuestion, questionIndex, visibleQuestions.length)}
                      onClose={() => setInlineHelp(null)}
                    />
                  )}
                </>
              )}
            </div>
          ) : !runningTest && !reviewing && reviewAttempt ? (
            <div className="study-achievement-view">
              <TestAchievementCard attempt={reviewAttempt} onReview={() => reviewHistory(reviewAttempt)} />
              <div className="study-achievement-links">
                <button type="button" className="link small" disabled={busy || generating || displayProgress !== null}
                  onClick={() => retakeAttempt(reviewAttempt)}>Retake</button>
                <button type="button" className="link small" disabled={busy || generating || displayProgress !== null}
                  onClick={() => void generateTest()}>{labels.makeNew}</button>
              </div>
              {historyList}
            </div>
          ) : !runningTest && !reviewing && questions.length === 0 ? (
            <div className="study-tool-empty">
              {insightsPanel}
              {setupControls}
              {actionButton(labels.makeNew, () => void generateTest())}
              {historyList}
            </div>
          ) : reviewing && reviewAttempt ? (
            <div className="study-review">
              <strong>
                {pendingMarkCount > 0
                  ? `${reviewAttempt.correct} of ${reviewAttempt.total} marks assessed · ${pendingMarkCount} still marking`
                  : `${reviewAttempt.correct} of ${reviewAttempt.total} marks`}
              </strong>
              {reviewQuestions.map((question, index) => {
                const result = reviewAttempt.scoreResults.find(item => item.questionId === question.id);
                const markState = pendingMarkState(question.id);
                const given = reviewAnswers[index];
                const choices = isExamQuestion(question) ? reviewChoices(question, given) : null;
                const image = given && typeof given === "object" && "dataUrl" in given ? given : null;
                const typed = typeof given === "string" ? given : image?.text ?? "";
                return (
                  <div key={question.id} className="study-review-question">
                    <p>{index + 1}. {question.prompt}</p>
                    {!isExamQuestion(question) ? (
                      <div className="study-review-choices">
                        {question.choices.map((choice, choiceIndex) => (
                          <span key={choiceIndex} className={choiceIndex === question.answer ? "correct"
                            : reviewAnswers[index] === choiceIndex ? "wrong" : ""}>{String.fromCharCode(65 + choiceIndex)} · {choice}</span>
                        ))}
                      </div>
                    ) : choices?.length ? (
                      <>
                        <div className="study-review-choices">
                          {choices.map((choice, choiceIndex) => (
                            <span key={choiceIndex} className={choice.correct ? "correct" : choice.selected ? "wrong" : ""}>
                              {choice.label ? `${choice.label} · ` : ""}{choice.text}
                            </span>
                          ))}
                        </div>
                        {!choices.some(choice => choice.selected) && (
                          <div className="study-review-answer"><small>No answer selected.</small></div>
                        )}
                        {result && (
                          <div className="study-review-answer">
                            <ReviewResultSummary result={result} />
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {image && <img className="study-review-image" src={image.dataUrl} alt="Your answer" />}
                        <div className="study-review-answer">
                          <small>{image ? `Your answer: image${typed.trim() ? ` · ${typed}` : ""}` : typed.trim() ? `Your answer: ${typed}` : "No answer"}</small>
                          {isExamQuestion(question) && question.kind === "objective" && question.answer ? <small>Correct answer: {question.answer}</small> : null}
                          {result && <ReviewResultSummary result={result} />}
                        </div>
                      </>
                    )}
                    {markState && (
                      <div className={`study-review-marking${markState.failed ? " failed" : ""}`} role="status">
                        {markState.failed ? (
                          <>
                            <span>{markState.error}</span>
                            <button type="button" className="link small" onClick={() => retryPendingQuestion(question.id)}>
                              Retry marking
                            </button>
                          </>
                        ) : (
                          <span>{markState.status}</span>
                        )}
                      </div>
                    )}
                    <button className="link small" aria-expanded={explainIndex === index} onClick={() => setExplainIndex(explainIndex === index ? null : index)}>
                      <Icon name="file" size={13} /> Explain · page {question.page}
                    </button>
                    {explanationFor(index)}
                  </div>
                );
              })}
              {explainIndex === null && reviewQuestions[0] && (
                <div className="study-review-help">
                  <button className="link small" onClick={() => setInlineHelp({ location: "review", index: 0 })}>
                    <Icon name="sparkle" size={13} /> Ask AI
                  </button>
                  {inlineHelp?.location === "review" && inlineHelp.index === 0 && (
                    <InlineTestHelp
                      key={`review-${reviewQuestions[0].id}-0`}
                      request={inlineHelpFor(reviewQuestions[0], 0, reviewQuestions.length)}
                      onClose={() => setInlineHelp(null)}
                    />
                  )}
                </div>
              )}
              <button className="study-generate" onClick={() => retakeAttempt(reviewAttempt)}>Retake</button>
              {actionButton(labels.makeNew, () => void generateTest())}
              {historyList}
            </div>
          ) : (
            <div className="study-tool-empty">
              {insightsPanel}
              <strong>{questions.length} questions{questions.length < MIN_START_QUESTIONS && displayProgress !== null ? ` (${MIN_START_QUESTIONS} needed to start)` : ""}</strong>
              <p>{labels.lastResult}: {completedAttempts[0]?.correct ?? 0} of {completedAttempts[0]?.total ?? 0} marks</p>
              {setupControls}
              <button className="study-generate" disabled={displayProgress !== null && questions.length < MIN_START_QUESTIONS} onClick={() => startTest()}>{labels.start}</button>
              {actionButton(labels.makeNew, () => void generateTest())}
              {historyList}
            </div>
          )}
          {cancelConfirmPanel}
        </section>
      )}

      {tab === "flashcards" && (
        <section className="study-tool-content">
          <div className="study-tool-title">
            <span className="study-tool-icon"><Icon name="note" size={16} /></span>
            <div><h2>Flashcards</h2></div>
          </div>
          {!study.flashcards.length ? (
            <div className="study-tool-empty">
              <p>Turn key terms and passages into review cards. Mark each card as remembered or needing practice.</p>
              {actionButton("Create flashcards", () => void generateFlashcards())}
            </div>
          ) : reviewQueue.length === 0 ? (
            <div className="study-tool-empty study-session-complete">
              <strong>Review session complete</strong>
              <p>All cards due for review are done.</p>
              <button className="study-generate" onClick={() => {
                setReviewQueue(study.flashcards);
                setReviewTotal(study.flashcards.length);
              }}>Review all cards</button>
              {actionButton("Create a new set", () => void generateFlashcards())}
            </div>
          ) : (
            <div className="study-card-review">
              <div className="study-card-count">{reviewQueue.length} of {reviewTotal} cards to review</div>
              <button className={`study-flashcard ${flipped ? "flipped" : ""}`} onClick={() => setFlipped(value => !value)}
                aria-label={flipped ? "Show flashcard question" : "Show flashcard answer"}>
                <span>{flipped ? "Back" : "Front"}</span>
                <strong>{flipped ? reviewQueue[0].back : reviewQueue[0].front}</strong>
                <small>{flipped ? "Select to flip back" : "Select to reveal the answer"}</small>
              </button>
              {flipped && (
                <>
                  <button className="link small" onClick={() => reveal(reviewQueue[0].page, reviewQueue[0].hint || reviewQueue[0].front)}>
                    <Icon name="file" size={13} /> Hint · page {reviewQueue[0].page}
                  </button>
                  <div className="study-review-actions">
                    <button className="btn ghost" onClick={() => markCard(false)}>Review again</button>
                    <button className="btn primary" onClick={() => markCard(true)}>I knew it</button>
                  </div>
                </>
              )}
              {actionButton("Create a new set", () => void generateFlashcards())}
            </div>
          )}
        </section>
      )}

      {tab === "summary" && (
        <section className="study-tool-content">
          <div className="study-tool-title">
            <span className="study-tool-icon"><Icon name="list" size={16} /></span>
            <div><h2>Document summary</h2></div>
          </div>
          {!study.summaries.length ? (
            <div className="study-tool-empty">
              <p>Create a short summary from the most relevant passages in this document.</p>
              {actionButton("Create summary", () => void generateSummary())}
            </div>
          ) : (
            <div className="study-summary">
              <div className="study-summary-range">
                <strong>Pages {study.summaries[summaryIndex]?.startPage ?? 1}-{study.summaries[summaryIndex]?.endPage ?? pdf.numPages}</strong>
                <small>Summary {summaryIndex + 1} of {study.summaries.length}</small>
              </div>
              {study.summaries[summaryIndex]?.lines.length ? study.summaries[summaryIndex].lines.map((line, index) => (
                <p key={`${index}-${line.text}`}>
                  {line.text}{" "}
                  <button className="link small" onClick={() => reveal(line.page, line.text.slice(0, 80))}>page {line.endPage && line.endPage > line.page ? `${line.page}-${line.endPage}` : line.page}</button>
                </p>
              )) : (
                <p className="study-summary-empty">No readable text was found in pages {study.summaries[summaryIndex]?.startPage ?? 1}-{study.summaries[summaryIndex]?.endPage ?? pdf.numPages}. Recognize these pages or refresh this range.</p>
              )}
              <div className="study-summary-nav">
                <button className="study-summary-arrow" aria-label="Previous summary" title="Previous summary"
                  disabled={summaryIndex <= 0} onClick={() => moveSummary(-1)}>
                  <Icon name="chevronLeft" size={15} />
                </button>
                <button className="study-summary-refresh" disabled={busy} onClick={() => void generateSummary(study.summaries[summaryIndex] ?? undefined)}>
                  <Icon name="rotate" size={13} /> {busy ? "Reading document." : "Refresh summary"}
                </button>
                <button className="study-summary-arrow" aria-label="Next summary" title="Next summary"
                  disabled={summaryIndex >= study.summaries.length - 1} onClick={() => moveSummary(1)}>
                  <Icon name="chevronRight" size={15} />
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {error && <div className="study-tool-error" role="alert">
        <p>{error}</p>
        {error.startsWith("No searchable text") && <button className="link small" onClick={onRecognizeText}>Recognize text</button>}
        {error.startsWith("Couldn't generate") && <button className="link small" disabled={busy || generating} onClick={() => void generateTest()}>Retry</button>}
      </div>}
    </div>
  );
}
