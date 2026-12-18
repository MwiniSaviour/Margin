import { useEffect, useRef, useState } from "react";
import { accrueActiveTime, createActiveTimer, markActiveTime } from "./activeTime";
import { documentText } from "./documentText";
import type { PDFDocumentProxy } from "./pdf";
import { Icon } from "./icons";
import { DrawingPad } from "./DrawingPad";
import { playAlert, primeAudio } from "./sounds";
import { Modal } from "./Dialogs";
import { createPortal } from "react-dom";
import {
  blueprintKeyFor,
  blueprints,
  criterionLabels,
} from "./examPatterns";
import type { RubricId } from "./examPatterns";
import {
  examPaperTranscript,
  questionCountForExam,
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
  buildFlashcards,
  buildSectionSummary,
  buildSummarySections,
  emptyDocumentStudy,
  ensureSummaryWindows,
  getDocumentStudy,
  getStudyActivities,
  normalizeTestAttempt,
  recordStudyActivity,
  studyInsights,
  updateDocumentStudy,
  type DocumentStudy,
  type ImageAnswer,
  type StudyInsights,
  type StudyQuestion,
  type SummarySection,
  type TestAnswerValue,
  type TestAttempt,
} from "./study";

type StudyTab = "quiz" | "flashcards" | "summary";

export const MIN_START_QUESTIONS = 3;

export interface TestGenerationRequest {
  mode: TestMode;
  examType: ExamType;
  count: number;
  pages?: number[] | null;
}

export interface TestScoreRequest {
  question: ExamQuestion;
  answer: TestAnswerValue;
  image?: string;
}

export interface TestHandoff {
  seed: string;
  transcript: string;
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
  onScoreItem?: (request: TestScoreRequest) => Promise<ScoreResult | null>;
  onContinueInAskAI?: (handoff: TestHandoff) => void;
  imageScoringSupported?: boolean;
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
  if (question.kind === "mcq") return typeof answer === "number" && answer === question.correctIndex;
  if (question.kind === "truefalse") return typeof answer === "boolean" && answer === question.correctBoolean;
  if (question.kind === "objective") return typeof answer === "string" && normalizedAnswer(answer) === normalizedAnswer(question.answer ?? "");
  return false;
}

function keyAnswer(question: ExamQuestion): string {
  if (question.kind === "mcq") return question.options?.[question.correctIndex ?? -1] ?? "";
  if (question.kind === "truefalse") return question.correctBoolean ? "True" : "False";
  return question.answer ?? question.explanation;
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
    const correct = question.correctIndex ?? -1;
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
  answer: string;
  explanation: string;
  criteria: string[];
  page: number;
}

export function explainFor(question: StudyQuestion | ExamQuestion, score?: ScoreResult): ExplainDetail {
  if (!isExamQuestion(question)) {
    return {
      answer: question.hint || question.choices[question.answer] || "",
      explanation: question.explanation,
      criteria: [],
      page: question.page,
    };
  }
  const criteria = score?.criterionScores.map(criterion => {
    const label = criterionLabels[criterion.id] ?? criterion.label;
    return `${label}: ${criterion.marks}/${criterion.max}`;
  }) ?? question.criteria?.map(criterion => criterionLabels[criterion] ?? criterion) ?? [];
  const explanation = score?.note ? `${question.explanation}\n\n${score.note}` : question.explanation;
  return { answer: keyAnswer(question), explanation, criteria, page: question.page };
}

export function continuePromptFor(question: StudyQuestion | ExamQuestion, index: number, mode: TestMode): string {
  const label = question.prompt;
  const followUp = mode === "exam"
    ? `Explain my answer to question ${index + 1} using the marking criteria and cite page ${question.page}.`
    : `Explain why the answer to question ${index + 1} is correct and cite page ${question.page}.`;
  return `${followUp}\nQuestion: ${label.replace(/\s+/g, " ").slice(0, 240)}`;
}

export function criteriaForMode(mode: TestMode, examType: ExamType, paper: ExamPaper | null = null): { rubrics: ReturnType<typeof rubricFor>[]; note: string } {
  if (mode === "quiz" || examType === "basic") {
    return {
      rubrics: [],
      note: "Every item is objective and carries one mark. Answers are compared with the document's answer key; no written or image answer is required.",
    };
  }
  const ids = new Set<RubricId>(["theory-short", "coem", "drawing-biology", "drawing-technical", "drawing-general"]);
  for (const question of paper?.questions ?? []) if (question.rubricId) ids.add(question.rubricId);
  return {
    rubrics: [...ids].map(id => rubricFor(id)),
    note: "Theory and drawing items are marked with the criteria below. Image answers are scored only by Gemini, OpenRouter, or a custom endpoint; a typed answer always works.",
  };
}

function fallbackScore(question: ExamQuestion, rubricId: RubricId, note: string): ScoreResult {
  const rubric = rubricFor(rubricId);
  return {
    questionId: question.id,
    rubricId,
    criterionScores: rubric.criteria.map(criterion => ({ id: criterion.id, label: criterion.label, marks: 0, max: criterion.max, evidence: "" })),
    total: 0,
    max: rubric.total,
    confidence: "low",
    needsReview: true,
    note,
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

export function StudyTools({ pdf, docId, docName: _docName, tab, onGoToPage, onRecognizeText, generationRequest, generationProgress = null, onGenerateTest, onScoreItem, onContinueInAskAI, imageScoringSupported = false, persist }: Props) {
  const [study, setStudy] = useState<DocumentStudy | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [scoring, setScoring] = useState(false);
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
  const [hintOpen, setHintOpen] = useState(false);
  useEffect(() => setHintOpen(false), [questionIndex]);
  const [insights, setInsights] = useState<StudyInsights | null>(null);
  const [imageAnswer, setImageAnswer] = useState<string | null>(null);
  const labels = testLabels(mode);
  const selectedPages = parseTestPageRange(pageFrom, pageTo, pdf.numPages);
  const activePaper = study?.paper && study.paper.mode === mode && (mode === "quiz" || study.paper.examType === examType) ? study.paper : null;
  const questions: (StudyQuestion | ExamQuestion)[] = activePaper?.questions ?? (mode === "quiz" ? study?.quiz ?? [] : []);
  const reviewQuestions = reviewAttempt?.questions ?? [];
  const reviewAnswers = reviewAttempt?.answers ?? [];
  const testTimer = useRef(createActiveTimer(Date.now()));
  const cardTimer = useRef(createActiveTimer(Date.now()));
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const timerPausedRef = useRef(false);
  const runningTestRef = useRef(false);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const partialPaperRef = useRef<ExamPaper | null>(null);
  timerPausedRef.current = timerEndAt === null;
  runningTestRef.current = runningTest;
  const legacyRebuilt = useRef(false);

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
    if (!persist) {
      setStudy(emptyDocumentStudy(docId));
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
          setStudy(saved);
          setQuizLimit(saved.quizLimit || Math.min(30, Math.max(1, saved.quiz.length || 8)));
          setSummaryIndex(Math.min(Math.max(0, saved.summaryIndex), Math.max(0, saved.summaries.length - 1)));
          const due = saved.flashcards.filter(card => card.dueAt <= Date.now());
          const queue = due.length ? due : saved.flashcards;
          setReviewQueue(queue);
          setReviewTotal(queue.length);
          setError("");
        }
      } catch {
        if (active) setError("Couldn't load saved study materials. Check storage access and try again.");
      }
    };
    void refresh();
    const channel = new BroadcastChannel("studyguide:study-changed");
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
    let active = true;
    void getStudyActivities().then(list => {
      if (active) setInsights(studyInsights(list, new Set([docId])));
    }).catch(() => { if (active) setInsights(null); });
    return () => { active = false; };
  }, [docId, reviewAttempt?.id]);

  const resetTestState = () => {
    runningTestRef.current = false;
    setRunningTest(false);
    setReviewing(false);
    setReviewAttempt(null);
    setQuestionIndex(0);
    setAnswer(null);
    setAnswers([]);
    setExplainIndex(null); setHintOpen(false);
    setImageAnswer(null);
    setRunningQuestions([]);
    setRunningPaperId(undefined);
    setConfirmCancel(false);
    setTimerEndAt(null);
    setTimerRemainingMs(0);
  };

  const toggleTimer = () => {
    primeAudio();
    const now = Date.now();
    markActiveTime(testTimer.current, now);
    if (timerEndAt !== null) {
      setTimerRemainingMs(Math.max(0, timerEndAt - now));
      setTimerEndAt(null);
      return;
    }
    if (timerRemainingMs > 0) setTimerEndAt(now + timerRemainingMs);
  };

  const setTimerMinutes = (value: number) => {
    const minutes = Math.min(180, Math.max(1, Math.trunc(Number(value)) || 1));
    const ms = minutes * 60_000;
    setTimerMinutesState(minutes);
    setTimerRemainingMs(ms);
    setTimerEndAt(Date.now() + ms);
  };

  const resetTimer = () => {
    setTimerMinutesState(Math.max(1, Math.ceil(timerSuggestedMs / 60_000)));
    setTimerRemainingMs(timerSuggestedMs);
    setTimerEndAt(Date.now() + timerSuggestedMs);
  };

  const save = async (update: (current: DocumentStudy) => DocumentStudy) => {
    setError("");
    if (!persist) {
      setStudy(current => update(current ?? emptyDocumentStudy(docId)));
      return;
    }
    try {
      const saved = await updateDocumentStudy(docId, update);
      setStudy(saved);
      const channel = new BroadcastChannel("studyguide:study-changed");
      channel.postMessage({ docId });
      channel.close();
    } catch {
      setError("Couldn't save this study material. Check available storage and try again.");
    }
  };

  const queueSave = (update: (current: DocumentStudy) => DocumentStudy) => {
    saveChain.current = saveChain.current.then(() => save(update)).catch(() => {});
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
    partialPaperRef.current = null;
    let startedFromPartial = false;
    setGenerating(true);
    const mergeQuestions = (incoming: ExamQuestion[]) => {
      if (!runningTestRef.current) return;
      setRunningQuestions(current => {
        const existing = new Set(current.map(question => question.id));
        const additions = incoming.filter(question => !existing.has(question.id));
        return additions.length ? [...current, ...additions] : current;
      });
    };
    const applyPartial = (partial: ExamPaper | null) => {
      if (!partial || partial.questions.length < MIN_START_QUESTIONS) return;
      const ready: ExamPaper = { ...partial, questions: partial.questions.slice(0, count) };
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
    try {
      const paper = await onGenerateTest({
        mode: request.mode, examType: request.examType, count, pages: request.pages ?? selectedPages,
      }, applyPartial);
      if (!paper) {
        const partial = partialPaperRef.current as ExamPaper | null;
        if (partial && partial.questions.length >= MIN_START_QUESTIONS) {
          setError(`Generation stopped after ${partial.questions.length} questions. You can still take this paper.`);
          return;
        }
        setError("Couldn't generate a paper. Try again.");
        return;
      }
      queueSave(current => ({ ...current, paper, quizLimit: count }));
      setError("");
      setMode(request.mode);
      setExamType(request.examType);
      setQuizLimit(count);
      if (runningTestRef.current) mergeQuestions(paper.questions);
      else resetTestState();
    } catch (error) {
      const detail = error instanceof Error ? error.message.trim() : typeof error === "string" ? error.trim() : "";
      setError(detail ? `Couldn't generate a paper: ${detail}` : "Couldn't generate a paper. Try again.");
    } finally {
      setGenerating(false);
    }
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

  const startTest = (nextQuestions = questions, paperId = activePaper?.id) => {
    if (!nextQuestions.length) return;
    setRunningQuestions(nextQuestions);
    setRunningPaperId(paperId);
    setAnswers([]);
    setAnswer(null);
    setQuestionIndex(0);
    setReviewing(false);
    setExplainIndex(null); setHintOpen(false);
    setImageAnswer(null);
    testTimer.current = createActiveTimer(Date.now());
    const suggested = suggestedTestDurationSeconds(nextQuestions) * 1000;
    setTimerSuggestedMs(suggested);
    setTimerMinutesState(Math.max(1, Math.ceil(suggested / 60_000)));
    setTimerRemainingMs(suggested);
    setTimerEndAt(Date.now() + suggested);
    runningTestRef.current = true;
    setRunningTest(true);
  };

  const recordAnswer = (value: TestAnswerValue) => {
    setAnswer(value);
    setAnswers(list => {
      const next = [...list];
      while (next.length <= questionIndex) next.push(null);
      next[questionIndex] = value;
      return next;
    });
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

  const recordAttempt = (value: TestAttempt) => {
    setStudy(current => appendQuizAttempt(current ?? emptyDocumentStudy(docId), value));
    if (!persist) return;
    void save(current => appendQuizAttempt(current, value));
  };

  const finishTest = async () => {
    if (!runningQuestions.length) return;
    const completedAt = Date.now();
    accrueActiveTime(testTimer.current, completedAt,
      document.visibilityState === "visible" && document.hasFocus());
    const durationMs = testTimer.current.totalMs;
    const filled = Array.from({ length: runningQuestions.length }, (_, index) => answers[index] ?? null);
    const scoreResults: ScoreResult[] = [];
    const criterionScores: CriterionScore[] = [];
    const sectionScores: Record<string, { correct: number; total: number }> = {};
    let correct = 0;
    let imageScoringCount = 0;
    setScoring(true);
    try {
      for (const [index, question] of runningQuestions.entries()) {
        const given = filled[index];
        let earned = 0;
        if (isExamQuestion(question) && !isObjectiveQuestion(question)) {
          const rubricId = question.rubricId ?? (question.kind === "essay" ? "coem" : "theory-short");
          const hasImage = acceptsImageAnswer(question, mode, examType) && !!given && typeof given === "object" && "dataUrl" in given;
          const image = hasImage && imageScoringSupported ? (given as ImageAnswer).dataUrl : undefined;
          const result = onScoreItem
            ? await onScoreItem({ question, answer: given, image })
            : null;
          const resolved = result ?? fallbackScore(question, rubricId, "Automatic scoring is unavailable; this item needs review.");
          scoreResults.push(resolved);
          criterionScores.push(...resolved.criterionScores);
          earned = resolved.total;
          if (image && !result?.needsReview) imageScoringCount++;
        } else if (scoreObjective(question, given)) {
          earned = markOf(question);
        }
        correct += earned;
        const section = isExamQuestion(question) ? question.section : "objective";
        const entry = sectionScores[section] ?? { correct: 0, total: 0 };
        entry.total += markOf(question);
        if (earned > 0) entry.correct += earned;
        sectionScores[section] = entry;
      }
    } finally {
      setScoring(false);
    }
    const total = activePaper && activePaper.questions === runningQuestions
      ? activePaper.totalMarks
      : runningQuestions.reduce((sum, question) => sum + markOf(question), 0);
    const attempt = normalizeTestAttempt({
      id: crypto.randomUUID(),
      mode,
      examType,
      paperId: runningPaperId,
      questions: runningQuestions,
      answers: filled,
      correct,
      total,
      completedAt,
      durationMs,
      criterionScores,
      scoreResults,
      modelAssisted: scoreResults.length > 0,
      imageScoringCount,
      sectionScores,
    });
    recordAttempt(attempt);
    if (persist) {
      void recordStudyActivity({
        kind: mode === "exam" ? "exam" : "quiz",
        mode,
        examType,
        docId,
        at: completedAt,
        durationMs,
        correct,
        total,
        criterionScores,
        imageScoringCount,
      }).catch(() => setError("Your result was saved, but its study activity couldn't be recorded."));
    }
    setReviewAttempt(attempt);
    setRunningTest(false);
    setReviewing(true);
  };

  const advanceTest = () => {
    if (!canContinue) return;
    if (questionIndex + 1 < runningQuestions.length) {
      setQuestionIndex(index => index + 1);
      setAnswer(null);
      setImageAnswer(null);
      setExplainIndex(null);
      setHintOpen(false);
      return;
    }
    void finishTest();
  };

  const reviewHistory = (attempt: TestAttempt) => {
    setMode(attempt.mode);
    setExamType(attempt.examType);
    setReviewAttempt(attempt);
    setAnswers(attempt.answers);
    setQuestionIndex(0);
    setReviewing(true);
    setRunningTest(false);
    setExplainIndex(null); setHintOpen(false);
    setImageAnswer(null);
  };

  const deleteAttempt = (id: string) => {
    if (reviewAttempt?.id === id) {
      setReviewAttempt(null);
      setReviewing(false);
      setExplainIndex(null); setHintOpen(false);
    }
    void save(current => ({
      ...current,
      quizHistory: current.quizHistory.filter(attempt => attempt.id !== id),
      quizAttempts: current.quizHistory.some(attempt => attempt.id === id)
        ? Math.max(0, current.quizAttempts - 1) : current.quizAttempts,
    }));
  };

  const retakeAttempt = (attempt: TestAttempt) => startTest(attempt.questions, attempt.paperId);

  const reveal = (page: number, text: string) => {
    onGoToPage(page);
    window.dispatchEvent(new CustomEvent("studyguide:reveal-text", { detail: { page, text } }));
  };

  const handoff = (question: StudyQuestion | ExamQuestion, index: number): TestHandoff => {
    const reviewed = reviewing && reviewAttempt ? reviewAttempt : null;
    const paper = reviewed ? paperFromAttempt(reviewed, docId) : activePaper ?? {
      id: `quiz-${docId}`,
      mode,
      examType,
      title: labels.mode,
      instructions: "",
      questions: questions.filter((item): item is ExamQuestion => isExamQuestion(item)),
      totalMarks: questions.reduce((sum, item) => sum + markOf(item), 0),
      blueprint: {},
      generatedAt: Date.now(),
      model: "",
      reviewNotes: [],
    };
    return {
      seed: continuePromptFor(question, index, reviewed?.mode ?? mode),
      transcript: examPaperTranscript(paper, 3500),
    };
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

  if (!study) return <div className="study-tools-loading" role="status">Loading study materials…</div>;

  const displayProgress = generationProgress === null ? null : Math.min(95, Math.max(
    generationProgress, Math.round((questions.length / Math.max(1, quizLimit)) * 100)));
  const actionButton = (label: string, action: () => void) => (
    <button className="study-generate" disabled={busy || generating || displayProgress !== null} onClick={action}>
      {busy ? "Reading document." : displayProgress !== null ? "Writing paper." : generating ? "Building paper." : label}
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
  const historyList = attempts.length > 0 ? (
    <div className="study-quiz-history">
      <div className="study-quiz-history-head">
        <strong>{labels.past}</strong>
        <small>{attempts.length} taken</small>
      </div>
      {attempts.map(attempt => (
        <div className="study-quiz-history-row" key={attempt.id}>
          <div>
            <strong>{attempt.correct} of {attempt.total} marks</strong>
            <small>{new Date(attempt.completedAt).toLocaleDateString()} · {Math.max(1, Math.round(attempt.durationMs / 1000))}s</small>
          </div>
          <div className="study-quiz-history-actions">
            <button className="link small" onClick={() => reviewHistory(attempt)}>Review</button>
            <button className="link small" onClick={() => retakeAttempt(attempt)}>Retake</button>
            <button className="link small" onClick={() => deleteAttempt(attempt.id)}>Delete</button>
          </div>
        </div>
      ))}
    </div>
  ) : null;

  const insightsPanel = mode === "exam" && insights ? (
    <div className="study-insights">
      <strong>{labels.insights}</strong>
      <div className="study-insight-grid">
        <span>Exam accuracy <strong>{insights.examAccuracy === null ? "—" : `${insights.examAccuracy}%`}</strong></span>
        <span>Entrance <strong>{insights.examByType.basic.accuracy === null ? "—" : `${insights.examByType.basic.accuracy}%`}</strong></span>
        <span>Standard <strong>{insights.examByType.standard.accuracy === null ? "—" : `${insights.examByType.standard.accuracy}%`}</strong></span>
        <span>Image-scored <strong>{insights.imageScoringCount}</strong></span>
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
    return (
      <div className="study-explain" role="status">
        <strong>Explain · page {detail.page}</strong>
        <p className="study-explain-text">{detail.explanation}</p>
        <p className="study-explain-answer">Answer: {detail.answer}</p>
        <div className="study-explain-actions">
          <button className="link small" onClick={() => reveal(detail.page, detail.answer)}>
            <Icon name="file" size={13} /> page {detail.page}
          </button>
          {onContinueInAskAI && (
            <button className="link small" onClick={() => onContinueInAskAI(handoff(question, index))}>
              <Icon name="sparkle" size={13} /> Continue in Ask AI
            </button>
          )}
        </div>
      </div>
    );
  };

  const currentQuestion = visibleQuestions[questionIndex];
  const examQuestion = currentQuestion && isExamQuestion(currentQuestion) ? currentQuestion : null;
  const currentNeedsImage = currentQuestion ? acceptsImageAnswer(currentQuestion, mode, examType) : false;
  const hintText = currentQuestion ? clueForQuestion(currentQuestion) : "";
  const revealText = currentQuestion ? (examQuestion ? examQuestion.source : (currentQuestion as StudyQuestion).explanation).trim() : "";

  return (
    <div className="study-tools" aria-label="Test study tools">
      {tab === "quiz" && (
        <section className="study-tool-content">
          <div className="study-tool-title">
            {runningTest && !reviewing ? (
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
            ) : (
              <div className="study-mode-toggle" role="group" aria-label="Test mode">
                <button aria-pressed={mode === "quiz"} className={mode === "quiz" ? "active" : ""}
                  onClick={() => { resetTestState(); setMode("quiz"); }}>Practice quiz</button>
                <button aria-pressed={mode === "exam"} className={mode === "exam" ? "active" : ""}
                  onClick={() => { resetTestState(); setMode("exam"); }}>Practice examination</button>
              </div>
            )}
            {runningTest && !reviewing && (
              <>
                <button className="link small study-end-button" aria-label={labels.end} disabled={scoring}
                  onClick={() => { void finishTest(); }}>{labels.end}</button>
                <button className="link small study-cancel-button" aria-label={labels.cancel}
                  onClick={() => setConfirmCancel(true)}>{labels.cancel}</button>
              </>
            )}
          </div>
          {runningTest && !reviewing && (
            <div className="study-test-title" role="heading" aria-level={3}>{activePaper?.title ?? labels.mode}</div>
          )}
          {mode === "exam" && (
            <div className="study-mode-row">
              <div className="study-mode-toggle" role="group" aria-label="Examination type">
                <button aria-pressed={examType === "basic"} className={examType === "basic" ? "active" : ""}
                  onClick={() => { resetTestState(); setExamType("basic"); }}>Entrance (basic)</button>
                <button aria-pressed={examType === "standard"} className={examType === "standard" ? "active" : ""}
                  onClick={() => { resetTestState(); setExamType("standard"); }}>Standard</button>
              </div>
            </div>
          )}
          {!runningTest && insightsPanel}
          {displayProgress !== null && displayProgress < 100 ? (
            <p className="study-generating" role="status">
              Generating your {mode === "exam" ? "examination" : "quiz"}: {displayProgress}%.
              {questions.length >= MIN_START_QUESTIONS && " You can start now; more questions are still being written."}
            </p>
          ) : generating ? (
            <p className="study-generating" role="status">Generating your {mode === "exam" ? "examination" : "quiz"}…</p>
          ) : null}
          {runningTest && currentQuestion ? (
            <div className="study-quiz">
              <div className="study-quiz-progress">Question {questionIndex + 1} of {visibleQuestions.length}
                {examQuestion && <span> · {examQuestion.marks} mark{examQuestion.marks === 1 ? "" : "s"}</span>}</div>
              <p className="study-question">{currentQuestion.prompt}</p>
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
                    const correctIndex = !examQuestion ? currentQuestion!.answer : examQuestion.correctIndex ?? -1;
                    const correct = answer !== null && index === correctIndex;
                    const wrong = answer === index && !correct;
                    return <button key={`${currentQuestion.id}-${index}`} className={correct ? "correct" : wrong ? "wrong" : ""}
                      disabled={answer !== null} onClick={() => chooseAnswer(index)}>
                      <span>{String.fromCharCode(65 + index)}</span>{choice}
                    </button>;
                  })}
                </div>
              ) : examQuestion.kind === "truefalse" ? (
                <div className="study-choices" role="group" aria-label="Answer choices">
                  {[true, false].map(value => (
                    <button key={String(value)} disabled={answer !== null}
                      className={answer !== null && value === examQuestion.correctBoolean ? "correct" : answer === value ? "wrong" : ""}
                      onClick={() => chooseAnswer(value)}>{value ? "True" : "False"}</button>
                  ))}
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
                        <p className="study-image-notice">Image scoring needs Gemini, OpenRouter, or a custom endpoint. You can still submit notes with your drawing.</p>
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
                            <p className="study-image-notice">Image scoring needs Gemini, OpenRouter, or a custom endpoint. You can still submit a typed answer.</p>
                          )}
                          {imageAnswer && <img className="study-image-preview" src={imageAnswer} alt="Your answer" />}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
              {answer !== null && (
                <div className={`study-feedback ${!isObjectiveQuestion(currentQuestion) ? "" : scoreObjective(currentQuestion, answer) ? "correct" : "wrong"}`} role="status">
                  <p>{!isObjectiveQuestion(currentQuestion)
                    ? "Answer recorded. Written and drawing items are marked when you finish."
                    : currentQuestion.explanation}</p>
                  {scoring && <p>Scoring your written answer…</p>}
                  <div className="study-feedback-actions">
                    {onContinueInAskAI && (
                      <button className="link small" onClick={() => onContinueInAskAI(handoff(currentQuestion, questionIndex))}>
                        <Icon name="sparkle" size={13} /> Ask AI
                      </button>
                    )}
                    <button className="btn primary study-next-button" disabled={scoring} onClick={advanceTest}>
                      {scoring ? "Scoring…" : questionIndex + 1 === visibleQuestions.length
                        ? (mode === "exam" ? "Finish examination" : "Finish quiz") : (
                          <>
                            <span className="study-next-long">Next question</span>
                            <span className="study-next-short">Next</span>
                          </>
                        )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : !runningTest && !reviewing && questions.length === 0 ? (
            <div className="study-tool-empty">
              {setupControls}
              {actionButton(labels.makeNew, () => void generateTest())}
              {historyList}
            </div>
          ) : reviewing && reviewAttempt ? (
            <div className="study-review">
              <strong>{reviewAttempt.correct} of {reviewAttempt.total} marks</strong>
              {reviewQuestions.map((question, index) => {
                const result = reviewAttempt.scoreResults.find(item => item.questionId === question.id);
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
                            <span>{result.total}/{result.max} marks · {result.confidence} confidence{result.needsReview ? " · needs review" : ""}</span>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {image && <img className="study-review-image" src={image.dataUrl} alt="Your answer" />}
                        <div className="study-review-answer">
                          <small>{image ? `Your answer: image${typed.trim() ? ` · ${typed}` : ""}` : typed.trim() ? `Your answer: ${typed}` : "No answer"}</small>
                          {isExamQuestion(question) && question.kind === "objective" && question.answer ? <small>Correct answer: {question.answer}</small> : null}
                          {result && <span>{result.total}/{result.max} marks · {result.confidence} confidence{result.needsReview ? " · needs review" : ""}</span>}
                        </div>
                      </>
                    )}
                    <button className="link small" aria-expanded={explainIndex === index} onClick={() => setExplainIndex(explainIndex === index ? null : index)}>
                      <Icon name="file" size={13} /> Explain · page {question.page}
                    </button>
                    {explanationFor(index)}
                  </div>
                );
              })}
              {onContinueInAskAI && explainIndex === null && reviewQuestions[0] && (
                <button className="link small" onClick={() => onContinueInAskAI(handoff(reviewQuestions[0], 0))}>
                  <Icon name="sparkle" size={13} /> Continue in Ask AI
                </button>
              )}
              <button className="study-generate" onClick={() => retakeAttempt(reviewAttempt)}>Retake</button>
              {actionButton(labels.makeNew, () => void generateTest())}
              {historyList}
            </div>
          ) : (
            <div className="study-tool-empty">
              <strong>{questions.length} questions{questions.length < MIN_START_QUESTIONS && displayProgress !== null ? ` (${MIN_START_QUESTIONS} needed to start)` : ""}</strong>
              <p>{labels.lastResult}: {attempts[0]?.correct ?? 0} of {attempts[0]?.total ?? 0} marks</p>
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
