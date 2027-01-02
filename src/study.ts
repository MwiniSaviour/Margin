import { getStudyRecord, updateStudyRecord } from "./recent";
import { measuredReadingWpm } from "./readingMetrics";
import {
  isExamQuestionKind, isExamType, isTestMode,
  type CriterionScore, type ExamPaper, type ExamQuestion, type ExamType, type ScoreResult, type TestMode,
} from "./examSchema";
import { MAX_SCORE_REQUESTS, type ScoreFailureCode } from "./scoreRouting";
import { normalizeReferenceDiagrams, type ReferenceDiagram } from "./referenceDiagram";

export interface StudyDocument {
  id: string;
  name: string;
}

export interface StudyLink {
  id: string;
  name: string;
  url: string;
}

export interface CourseTreeFile {
  kind: "file";
  id: string;
  name: string;
  path: string;
  documentId: string;
}

export interface CourseTreeFolder {
  kind: "folder";
  id: string;
  name: string;
  path: string;
  children: CourseTreeNode[];
}

export type CourseTreeNode = CourseTreeFolder | CourseTreeFile;

export interface CourseFolder {
  name: string;
  tree: CourseTreeNode[];
}

export interface StudyCourse {
  id: string;
  name: string;
  documents: StudyDocument[];
  links: StudyLink[];
  folder?: CourseFolder;
}

/** Only web addresses can be opened inside the reader; other schemes are refused. */
export function normalizeCourseUrl(value: string): string | null {
  try {
    const text = value.trim();
    if (!text || text.length > 2000) return null;
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

export interface StudyWorkspace {
  id: "workspace";
  courses: StudyCourse[];
}

export interface SummaryLine { text: string; page: number; endPage?: number }

export interface SummarySection {
  id: string;
  startPage: number;
  endPage: number;
  lines: SummaryLine[];
  updatedAt: number;
  variant: number;
}

export interface StudyQuestion {
  id: string;
  prompt: string;
  choices: string[];
  answer: number;
  explanation: string;
  page: number;
  hint?: string;
}

export interface StudyFlashcard {
  id: string;
  front: string;
  back: string;
  page: number;
  hint?: string;
  intervalDays: number;
  dueAt: number;
  reviews?: number;
  lastReviewedAt?: number;
}

export interface QuizAttempt {
  correct: number;
  total: number;
  completedAt: number;
}

/** An uploaded or drawn answer. The typed transcription stays usable when the provider cannot see images. */
export interface ImageAnswer {
  dataUrl: string;
  text?: string;
}

export type TestAnswerValue = number | boolean | string | ImageAnswer | null;

/** One attempt in the shared quiz/exam history. Older quiz records migrate to `mode: "quiz"`. */
export interface PendingMarkError {
  message: string;
  code?: ScoreFailureCode;
}

export interface PendingMark {
  questionId: string;
  automaticRequests: number;
  next: "auto" | "manual";
  lastError?: PendingMarkError;
  rejectedRoutes?: string[];
}

export interface AttemptMarking {
  pending: PendingMark[];
}

export interface TestAttempt extends QuizAttempt {
  id: string;
  mode: TestMode;
  examType: ExamType;
  questions: (StudyQuestion | ExamQuestion)[];
  answers: TestAnswerValue[];
  durationMs: number;
  paperId?: string;
  criterionScores: CriterionScore[];
  scoreResults: ScoreResult[];
  modelAssisted: boolean;
  imageScoringCount: number;
  sectionScores: Record<string, { correct: number; total: number }>;
  marking?: AttemptMarking;
  referenceDiagrams?: Record<string, ReferenceDiagram>;
}

/** Legacy shape still accepted by `appendQuizAttempt` and by saved quiz history. */
export interface QuizAttemptRecord extends QuizAttempt {
  id: string;
  questions: StudyQuestion[];
  answers: (number | null)[];
  durationMs: number;
  mode?: TestMode;
  examType?: ExamType;
}

export interface ActiveTestTimer {
  remainingMs: number;
  endAt: number | null;
  suggestedMs: number;
  minutes: number;
  elapsedMs: number;
}

/** One unfinished test per document, restored after tab, panel, document, or app changes. */
export interface ActiveTestSession {
  version: 1;
  mode: TestMode;
  examType: ExamType;
  questions: (StudyQuestion | ExamQuestion)[];
  answers: TestAnswerValue[];
  questionIndex: number;
  paperId?: string;
  /** Completed attempt that a retake or revisit updates, when one exists. */
  attemptId?: string;
  timer: ActiveTestTimer;
}

export interface DocumentStudy {
  id: string;
  quiz: StudyQuestion[];
  quizLimit: number;
  quizAttempts: number;
  quizHistory: TestAttempt[];
  /** The most recently generated model paper, kept so the selected test can be started again. */
  paper: ExamPaper | null;
  flashcards: StudyFlashcard[];
  summaries: SummarySection[];
  summaryIndex: number;
  lastAttempt: QuizAttempt | null;
  activeTest: ActiveTestSession | null;
}

export interface CourseProgress {
  percent: number;
  documents: number;
  quizzes: number;
  completedQuizzes: number;
  cards: number;
  reviewedCards: number;
  dueCards: number;
}

export interface StudyActivity {
  id: string;
  kind: "reading" | "quiz" | "exam" | "flashcard";
  docId: string;
  at: number;
  durationMs: number;
  pages?: number;
  /** Pages that qualified during this saved reading segment. */
  pageNumbers?: number[];
  /** Actual words on the pages that qualified during this segment. */
  wordsRead?: number;
  /** Active time on text pages, used as the WPM denominator. */
  readingMs?: number;
  correct?: number;
  total?: number;
  remembered?: boolean;
  mode?: TestMode;
  examType?: ExamType;
  criterionScores?: CriterionScore[];
  imageScoringCount?: number;
  /** Links a test activity to the history entry it represents. */
  attemptId?: string;
  /** Links a test activity to its paper so retakes replace the same score. */
  paperId?: string;
}

export interface ExamTypeInsight {
  attempts: number;
  correct: number;
  total: number;
  accuracy: number | null;
}

export interface CriterionAverage {
  average: number;
  max: number;
  samples: number;
}

export interface StudyInsights {
  minutesThisWeek: number;
  minutesLastWeek: number;
  daysThisWeek: number;
  currentStreak: number;
  readingWpm: number | null;
  readingWpmPrevious: number | null;
  readingWpmSessions: number;
  quizAccuracy: number | null;
  quizAttempts: number;
  examAccuracy: number | null;
  examAttempts: number;
  testAccuracy: number | null;
  testAttempts: number;
  examByType: Record<ExamType, ExamTypeInsight>;
  criterionAverages: Record<string, CriterionAverage>;
  imageScoringCount: number;
  reviewsThisWeek: number;
  dailyMinutes: { label: string; minutes: number }[];
}

interface StudyActivityLog {
  id: "analytics";
  events: StudyActivity[];
}

export async function getStudyActivities(): Promise<StudyActivity[]> {
  const saved = await getStudyRecord<StudyActivityLog>("analytics");
  return Array.isArray(saved?.events) ? saved.events.filter(isStudyActivity) : [];
}

export async function recordStudyActivity(activity: Omit<StudyActivity, "id">) {
  const event: StudyActivity = { ...activity, id: crypto.randomUUID() };
  const replaces = (existing: StudyActivity) => {
    if (existing.docId !== event.docId) return false;
    if (event.attemptId && existing.attemptId === event.attemptId) return true;
    return !!event.paperId && existing.paperId === event.paperId &&
      existing.kind === event.kind && existing.mode === event.mode && existing.examType === event.examType;
  };
  await updateStudyRecord<StudyActivityLog>("analytics", current => ({
    id: "analytics",
    events: [
      ...(Array.isArray(current?.events) ? current.events.filter(isStudyActivity).filter(existing => !replaces(existing)) : []),
      event,
    ].slice(-2000),
  }));
  const channel = new BroadcastChannel("margin:study-changed");
  channel.postMessage({ analytics: true });
  channel.close();
}

export function studyInsights(activities: StudyActivity[], documentIds: Set<string>, now = Date.now()): StudyInsights {
  const relevant = activities.filter(activity => documentIds.has(activity.docId) && isStudyActivity(activity));
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const weekStart = new Date(today);
  weekStart.setDate(weekStart.getDate() - 6);
  const previousStart = new Date(weekStart);
  previousStart.setDate(previousStart.getDate() - 7);
  const keyFor = (value: number) => {
    const date = new Date(value);
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  };
  const inThisWeek = relevant.filter(activity => activity.at >= weekStart.getTime() && activity.at <= now);
  const inLastWeek = relevant.filter(activity =>
    activity.at >= previousStart.getTime() && activity.at < weekStart.getTime());
  const dailyMinutes: StudyInsights["dailyMinutes"] = [];
  const days = new Set(inThisWeek.map(activity => keyFor(activity.at)));
  const allActivityDays = new Set(relevant.filter(activity => activity.at <= now).map(activity => keyFor(activity.at)));

  for (let offset = 6; offset >= 0; offset--) {
    const day = new Date(today);
    day.setDate(day.getDate() - offset);
    const dayKey = keyFor(day.getTime());
    const minutes = relevant.filter(activity => activity.at <= now && keyFor(activity.at) === dayKey)
      .reduce((sum, activity) => sum + activity.durationMs, 0) / 60_000;
    dailyMinutes.push({
      label: day.toLocaleDateString(undefined, { weekday: "short" }),
      minutes: Math.round(minutes * 10) / 10,
    });
  }

  const rateWindow = 30 * 86_400_000;
  const currentReading = relevant.filter(activity => activity.kind === "reading" &&
    activity.at >= now - rateWindow && activity.at <= now);
  const previousReading = relevant.filter(activity => activity.kind === "reading" &&
    activity.at >= now - rateWindow * 2 && activity.at < now - rateWindow);
  const currentWpm = measuredReadingWpm(currentReading);
  const previousWpm = measuredReadingWpm(previousReading);
  const recent = (kind: StudyActivity["kind"]) => relevant.filter(activity => activity.kind === kind &&
    activity.at >= now - 30 * 86_400_000 && activity.total && activity.total > 0);
  const quizEvents = recent("quiz");
  const quizTotal = quizEvents.reduce((sum, activity) => sum + (activity.total ?? 0), 0);
  const quizCorrect = quizEvents.reduce((sum, activity) => sum + (activity.correct ?? 0), 0);
  const examEvents = recent("exam");
  const examTotal = examEvents.reduce((sum, activity) => sum + (activity.total ?? 0), 0);
  const examCorrect = examEvents.reduce((sum, activity) => sum + (activity.correct ?? 0), 0);
  const examByType = (Object.fromEntries((["basic", "standard"] as ExamType[]).map(examType => {
    const events = examEvents.filter(activity => activity.examType === examType);
    const total = events.reduce((sum, activity) => sum + (activity.total ?? 0), 0);
    const correct = events.reduce((sum, activity) => sum + (activity.correct ?? 0), 0);
    return [examType, { attempts: events.length, correct, total, accuracy: total ? Math.round(correct / total * 100) : null }];
  }))) as StudyInsights["examByType"];
  const criterionTotals = new Map<string, { marks: number; max: number; samples: number }>();
  for (const activity of examEvents) {
    for (const criterion of activity.criterionScores ?? []) {
      if (!criterion || typeof criterion.id !== "string" || !Number.isFinite(criterion.marks) || !Number.isFinite(criterion.max)) continue;
      const entry = criterionTotals.get(criterion.id) ?? { marks: 0, max: 0, samples: 0 };
      entry.marks += criterion.marks;
      entry.max += criterion.max;
      entry.samples++;
      criterionTotals.set(criterion.id, entry);
    }
  }
  const criterionAverages = Object.fromEntries([...criterionTotals.entries()].map(([id, entry]) => [id, {
    average: entry.max ? Math.round(entry.marks / entry.max * 100) : 0,
    max: Math.round(entry.max / entry.samples),
    samples: entry.samples,
  }])) as Record<string, CriterionAverage>;
  const imageScoringCount = examEvents.reduce((sum, activity) => sum + Math.max(0, activity.imageScoringCount ?? 0), 0);
  let currentStreak = 0;
  let streakDay = new Date(today);
  if (!allActivityDays.has(keyFor(streakDay.getTime()))) {
    streakDay.setDate(streakDay.getDate() - 1);
    if (!allActivityDays.has(keyFor(streakDay.getTime()))) streakDay = new Date(0);
  }
  while (streakDay.getTime() > 0 && allActivityDays.has(keyFor(streakDay.getTime()))) {
    currentStreak++;
    streakDay.setDate(streakDay.getDate() - 1);
  }

  return {
    minutesThisWeek: Math.round(inThisWeek.reduce((sum, activity) => sum + activity.durationMs, 0) / 60_000 * 10) / 10,
    minutesLastWeek: Math.round(inLastWeek.reduce((sum, activity) => sum + activity.durationMs, 0) / 60_000 * 10) / 10,
    daysThisWeek: days.size,
    currentStreak,
    readingWpm: currentWpm.readingWpm,
    readingWpmPrevious: previousWpm.readingWpm,
    readingWpmSessions: currentWpm.wpmSessions,
    quizAccuracy: quizTotal ? Math.round(quizCorrect / quizTotal * 100) : null,
    quizAttempts: quizEvents.length,
    examAccuracy: examTotal ? Math.round(examCorrect / examTotal * 100) : null,
    examAttempts: examEvents.length,
    testAccuracy: quizTotal + examTotal
      ? Math.round((quizCorrect + examCorrect) / (quizTotal + examTotal) * 100)
      : null,
    testAttempts: quizEvents.length + examEvents.length,
    examByType,
    criterionAverages,
    imageScoringCount,
    reviewsThisWeek: inThisWeek.filter(activity => activity.kind === "flashcard").length,
    dailyMinutes,
  };
}

export function documentReadingPace(activities: StudyActivity[], docId: string): number | null {
  const reading = activities.filter(activity => activity.docId === docId && activity.kind === "reading" &&
    isStudyActivity(activity));
  const durationMs = reading.reduce((sum, activity) => sum + activity.durationMs, 0);
  const pages = reading.reduce((sum, activity) => sum + (activity.pages ?? 0), 0);
  return durationMs >= 5 * 60_000 && pages >= 3 ? durationMs / 60_000 / pages : null;
}

export function courseProgress(course: StudyCourse, recent: Map<string, { lastPage: number; pages: number }>,
  studies: Map<string, DocumentStudy>, now = Date.now()): CourseProgress {
  let readingTotal = 0;
  let quizzes = 0;
  let completedQuizzes = 0;
  let quizScore = 0;
  let cards = 0;
  let reviewedCards = 0;
  let dueCards = 0;

  for (const document of course.documents) {
    const recentFile = recent.get(document.id);
    if (recentFile && recentFile.pages > 0) {
      readingTotal += Math.min(1, Math.max(0, recentFile.lastPage / recentFile.pages));
    }
    const saved = studies.get(document.id);
    if (!saved) continue;
    if (saved.quiz.length) {
      quizzes++;
      if (saved.lastAttempt && saved.lastAttempt.total > 0) {
        completedQuizzes++;
        quizScore += Math.min(1, Math.max(0, saved.lastAttempt.correct / saved.lastAttempt.total));
      }
    }
    for (const card of saved.flashcards) {
      cards++;
      const reviewed = (card.reviews ?? (card.intervalDays > 0 ? 1 : 0)) > 0;
      if (reviewed) {
        reviewedCards++;
        if (card.dueAt <= now) dueCards++;
      }
    }
  }

  const signals: number[] = [];
  if (course.documents.length) signals.push(readingTotal / course.documents.length);
  if (quizzes) signals.push(quizScore / quizzes);
  if (cards) signals.push(reviewedCards / cards);
  return {
    percent: signals.length ? Math.round(signals.reduce((sum, value) => sum + value, 0) / signals.length * 100) : 0,
    documents: course.documents.length,
    quizzes,
    completedQuizzes,
    cards,
    reviewedCards,
    dueCards,
  };
}

const EMPTY_WORKSPACE: StudyWorkspace = { id: "workspace", courses: [] };
export const emptyDocumentStudy = (docId: string): DocumentStudy => ({
  id: `document:${docId}`,
  quiz: [],
  quizLimit: 8,
  quizAttempts: 0,
  quizHistory: [],
  paper: null,
  flashcards: [],
  summaries: [],
  summaryIndex: 0,
  lastAttempt: null,
  activeTest: null,
});

function isImageAnswer(value: unknown): value is ImageAnswer {
  return !!value && typeof value === "object" && typeof (value as ImageAnswer).dataUrl === "string" &&
    ((value as ImageAnswer).text === undefined || typeof (value as ImageAnswer).text === "string");
}

function isTestAnswerValue(value: unknown): value is TestAnswerValue {
  return value === null || typeof value === "number" || typeof value === "boolean" || typeof value === "string" || isImageAnswer(value);
}

function isCriterionScore(value: unknown): value is CriterionScore {
  return !!value && typeof value === "object" && typeof (value as CriterionScore).id === "string" &&
    Number.isFinite((value as CriterionScore).marks) && Number.isFinite((value as CriterionScore).max);
}

function isScoreResult(value: unknown): value is ScoreResult {
  return !!value && typeof value === "object" && typeof (value as ScoreResult).questionId === "string" &&
    Array.isArray((value as ScoreResult).criterionScores) && Number.isFinite((value as ScoreResult).total);
}

function isTestAttempt(value: unknown): value is TestAttempt {
  if (!value || typeof value !== "object") return false;
  const attempt = value as TestAttempt;
  return typeof attempt.id === "string" && Array.isArray(attempt.questions) &&
    Array.isArray(attempt.answers) && attempt.answers.every(isTestAnswerValue) &&
    Number.isInteger(attempt.correct) && Number.isInteger(attempt.total) &&
    Number.isFinite(attempt.completedAt) && Number.isFinite(attempt.durationMs) &&
    (attempt.mode === undefined || isTestMode(attempt.mode)) &&
    (attempt.examType === undefined || isExamType(attempt.examType));
}

function isActiveTestQuestion(value: unknown): value is StudyQuestion | ExamQuestion {
  if (isStudyQuestion(value)) return true;
  if (!value || typeof value !== "object") return false;
  const question = value as ExamQuestion;
  return typeof question.id === "string" && isExamQuestionKind(question.kind) &&
    typeof question.prompt === "string" && Number.isFinite(question.page) &&
    Number.isFinite(question.marks) && question.marks >= 0 &&
    typeof question.source === "string" && typeof question.explanation === "string" &&
    (question.options === undefined || (Array.isArray(question.options) && question.options.every(option => typeof option === "string"))) &&
    (question.correctIndex === undefined || Number.isInteger(question.correctIndex)) &&
    (question.correctBoolean === undefined || typeof question.correctBoolean === "boolean") &&
    (question.answer === undefined || typeof question.answer === "string") &&
    (question.hint === undefined || typeof question.hint === "string") &&
    (question.criteria === undefined || (Array.isArray(question.criteria) && question.criteria.every(item => typeof item === "string"))) &&
    (question.rubricId === undefined || typeof question.rubricId === "string") &&
    (question.imageAnswer === undefined || typeof question.imageAnswer === "boolean") &&
    (question.bloom === undefined || typeof question.bloom === "string");
}

function isActiveTestSession(value: unknown): value is ActiveTestSession {
  if (!value || typeof value !== "object") return false;
  const session = value as ActiveTestSession;
  const timer = session.timer;
  if (session.version !== 1 || !isTestMode(session.mode) || !isExamType(session.examType)) return false;
  if (!Array.isArray(session.questions) || !session.questions.length || session.questions.length > 30) return false;
  for (let index = 0; index < session.questions.length; index++) {
    if (!isActiveTestQuestion(session.questions[index])) return false;
  }
  if (!Number.isInteger(session.questionIndex) || session.questionIndex < 0 || session.questionIndex >= session.questions.length) return false;
  if (!Array.isArray(session.answers) || session.answers.length > session.questions.length) return false;
  for (let index = 0; index < session.answers.length; index++) {
    if (!isTestAnswerValue(session.answers[index])) return false;
  }
  if (session.paperId !== undefined && typeof session.paperId !== "string") return false;
  if (session.attemptId !== undefined && (typeof session.attemptId !== "string" || !session.attemptId.trim())) return false;
  if (!timer || typeof timer !== "object") return false;
  return Number.isFinite(timer.remainingMs) && timer.remainingMs >= 0 && timer.remainingMs <= 86_400_000 &&
    (timer.endAt === null || Number.isFinite(timer.endAt)) &&
    Number.isFinite(timer.suggestedMs) && timer.suggestedMs >= 0 && timer.suggestedMs <= 86_400_000 &&
    Number.isInteger(timer.minutes) && timer.minutes >= 1 && timer.minutes <= 180 &&
    Number.isFinite(timer.elapsedMs) && timer.elapsedMs >= 0;
}

function storedActiveTest(value: unknown): ActiveTestSession | null {
  if (value === undefined || value === null) return null;
  if (!isActiveTestSession(value)) {
    throw new Error("Saved test progress is invalid and was kept unchanged. Restore a study backup or clear saved study data before continuing.");
  }
  return value;
}

/** Tags and sanitizes a legacy quiz record so the whole history has one shape. */
const SCORE_FAILURE_CODES: ReadonlySet<string> = new Set<ScoreFailureCode>([
  "cancelled", "unsupported", "unreadable", "transient", "auth", "config",
  "missing-model", "unavailable", "input", "render",
]);

function parseAttemptMarking(
  value: unknown,
  questionIds: ReadonlySet<string>,
  markedQuestionIds: ReadonlySet<string>,
): AttemptMarking | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Saved test marking is invalid.");
  }
  const pendingValue = (value as { pending?: unknown }).pending;
  if (!Array.isArray(pendingValue) || !pendingValue.length) {
    throw new Error("Saved test marking has no pending answers.");
  }
  const seen = new Set<string>();
  const pending: PendingMark[] = pendingValue.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Saved test marking entry is invalid.");
    }
    const mark = raw as Record<string, unknown>;
    const questionId = mark.questionId;
    if (typeof questionId !== "string" || !questionId.trim() || seen.has(questionId)) {
      throw new Error("Saved test marking question is invalid.");
    }
    if (!questionIds.has(questionId)) {
      throw new Error("Saved test marking question does not belong to the attempt.");
    }
    if (markedQuestionIds.has(questionId)) {
      throw new Error("Saved test marking question is already marked.");
    }
    seen.add(questionId);
    if (!Number.isInteger(mark.automaticRequests) ||
      (mark.automaticRequests as number) < 0 || (mark.automaticRequests as number) > MAX_SCORE_REQUESTS) {
      throw new Error("Saved test marking budget is invalid.");
    }
    if (mark.next !== "auto" && mark.next !== "manual") {
      throw new Error("Saved test marking state is invalid.");
    }
    let lastError: PendingMarkError | undefined;
    if (mark.lastError !== undefined) {
      if (!mark.lastError || typeof mark.lastError !== "object" || Array.isArray(mark.lastError)) {
        throw new Error("Saved test marking error is invalid.");
      }
      const error = mark.lastError as Record<string, unknown>;
      if (typeof error.message !== "string" || !error.message.trim()) {
        throw new Error("Saved test marking error is invalid.");
      }
      if (error.code !== undefined &&
        (typeof error.code !== "string" || !SCORE_FAILURE_CODES.has(error.code))) {
        throw new Error("Saved test marking error code is invalid.");
      }
      lastError = {
        message: error.message.slice(0, 500),
        ...(typeof error.code === "string" ? { code: error.code as ScoreFailureCode } : {}),
      };
    }
    let rejectedRoutes: string[] | undefined;
    if (mark.rejectedRoutes !== undefined) {
      if (!Array.isArray(mark.rejectedRoutes) || mark.rejectedRoutes.some(route =>
        typeof route !== "string" || !route.trim() || route.length > 2048) ||
        new Set(mark.rejectedRoutes).size !== mark.rejectedRoutes.length) {
        throw new Error("Saved test marking rejected routes are invalid.");
      }
      rejectedRoutes = [...mark.rejectedRoutes];
    }
    return {
      questionId,
      automaticRequests: mark.automaticRequests as number,
      next: mark.next,
      ...(lastError ? { lastError } : {}),
      ...(rejectedRoutes ? { rejectedRoutes } : {}),
    };
  });
  return { pending };
}

export function normalizeTestAttempt(value: TestAttempt | QuizAttemptRecord): TestAttempt {
  const {
    marking: rawMarking,
    referenceDiagrams: rawReferenceDiagrams,
    ...attempt
  } = value as TestAttempt & { marking?: unknown; referenceDiagrams?: unknown };
  const questions = Array.isArray(attempt.questions) ? attempt.questions : [];
  const answers = Array.isArray(attempt.answers) ? attempt.answers.filter(isTestAnswerValue) : [];
  const scoreResults = Array.isArray(attempt.scoreResults) ? attempt.scoreResults.filter(isScoreResult) : [];
  const questionIds = new Set(
    questions.flatMap(question => question && typeof question === "object" && typeof question.id === "string" ?
      [question.id] : []),
  );
  const marking = parseAttemptMarking(rawMarking, questionIds, new Set(scoreResults.map(result => result.questionId)));
  const referenceDiagrams = normalizeReferenceDiagrams(rawReferenceDiagrams, questionIds);
  return {
    ...attempt,
    id: typeof attempt.id === "string" && attempt.id ? attempt.id : crypto.randomUUID(),
    mode: isTestMode(attempt.mode) ? attempt.mode : "quiz",
    examType: isExamType(attempt.examType) ? attempt.examType : "basic",
    questions,
    answers,
    correct: Number.isInteger(attempt.correct) ? attempt.correct : 0,
    total: Number.isInteger(attempt.total) ? attempt.total : 0,
    completedAt: Number.isFinite(attempt.completedAt) ? attempt.completedAt : Date.now(),
    durationMs: Number.isFinite(attempt.durationMs) ? attempt.durationMs : 0,
    paperId: typeof attempt.paperId === "string" ? attempt.paperId : undefined,
    criterionScores: Array.isArray(attempt.criterionScores) ?
      attempt.criterionScores.filter(isCriterionScore) : [],
    scoreResults,
    modelAssisted: attempt.modelAssisted === true,
    imageScoringCount: Number.isFinite(attempt.imageScoringCount) ? Math.max(0, attempt.imageScoringCount) : 0,
    sectionScores: attempt.sectionScores && typeof attempt.sectionScores === "object" ?
      attempt.sectionScores : {},
    ...(marking ? { marking } : {}),
    ...(referenceDiagrams ? { referenceDiagrams } : {}),
  };
}

export function normalizeQuizHistory(value: unknown, limit = 20): TestAttempt[] {
  if (!Array.isArray(value)) return [];
  const completedLimit = Math.max(1, limit);
  const result: TestAttempt[] = [];
  let completed = 0;
  for (const raw of value) {
    if (!isTestAttempt(raw)) continue;
    const attempt = normalizeTestAttempt(raw);
    if (attempt.marking) {
      result.push(attempt);
    } else if (completed < completedLimit) {
      result.push(attempt);
      completed += 1;
    }
  }
  return result;
}

function isExamPaperValue(value: unknown): value is ExamPaper {
  if (!value || typeof value !== "object") return false;
  const paper = value as ExamPaper;
  return typeof paper.id === "string" && isTestMode(paper.mode) && isExamType(paper.examType) &&
    Array.isArray(paper.questions) && paper.questions.every(question => !!question &&
      typeof question.id === "string" && isExamQuestionKind(question.kind) &&
      typeof question.prompt === "string" && Number.isFinite(question.page) && Number.isFinite(question.marks));
}

function attemptQuestionIds(attempt: TestAttempt): Set<string> {
  return new Set(attempt.questions.flatMap(question =>
    question && typeof question === "object" && typeof question.id === "string" ? [question.id] : []));
}

/** Keeps diagram entries saved against the latest stored attempt when a mark update carries a stale copy. */
export function preserveReferenceDiagrams(updated: TestAttempt, stored: TestAttempt | undefined): TestAttempt {
  const questionIds = attemptQuestionIds(updated);
  const fromUpdated = normalizeReferenceDiagrams(updated.referenceDiagrams, questionIds);
  const fromStored = stored ? normalizeReferenceDiagrams(stored.referenceDiagrams, questionIds) : undefined;
  const merged = { ...fromUpdated, ...fromStored };
  if (!Object.keys(merged).length) {
    if (updated.referenceDiagrams === undefined) return updated;
    const { referenceDiagrams: _discarded, ...rest } = updated;
    return rest;
  }
  return { ...updated, referenceDiagrams: merged };
}

export function withReferenceDiagram(attempt: TestAttempt, questionId: string, diagram: ReferenceDiagram): TestAttempt {
  if (!attemptQuestionIds(attempt).has(questionId)) return attempt;
  const entry = normalizeReferenceDiagrams({ [questionId]: diagram }, new Set([questionId]));
  if (!entry) return attempt;
  const current = normalizeReferenceDiagrams(attempt.referenceDiagrams, attemptQuestionIds(attempt)) ?? {};
  return { ...attempt, referenceDiagrams: { ...current, ...entry } };
}

/** Updates one diagram entry on the latest stored attempt, leaving every other attempt field alone. */
export function saveReferenceDiagram(
  study: DocumentStudy,
  attemptId: string,
  questionId: string,
  diagram: ReferenceDiagram,
): DocumentStudy {
  let changed = false;
  const quizHistory = study.quizHistory.map(item => {
    if (item.id !== attemptId) return item;
    const next = withReferenceDiagram(item, questionId, diagram);
    if (next === item) return item;
    changed = true;
    return next;
  });
  return changed ? { ...study, quizHistory } : study;
}

/** Groups a retake of the same test together so it updates one result. */
export function attemptSeriesKey(attempt: Pick<TestAttempt, "id" | "paperId" | "mode" | "examType" | "questions">): string {
  const paperId = typeof attempt.paperId === "string" ? attempt.paperId.trim() : "";
  if (paperId) return `paper:${paperId}`;
  const questions = Array.isArray(attempt.questions) ? attempt.questions : [];
  const ids = questions
    .map(question => question && typeof question.id === "string" ? question.id : "")
    .filter(Boolean);
  if (ids.length) {
    const mode = attempt.mode || "quiz";
    const examType = attempt.examType || "basic";
    return `questions:${mode}:${examType}:${JSON.stringify([...ids].sort())}`;
  }
  return `attempt:${typeof attempt.id === "string" && attempt.id ? attempt.id : "unknown"}`;
}

export function appendQuizAttempt(study: DocumentStudy, attempt: TestAttempt | QuizAttemptRecord, limit = 20): DocumentStudy {
  const normalized = normalizeTestAttempt(attempt);
  const seriesKey = attemptSeriesKey(normalized);
  const replaced = study.quizHistory.filter(item => item.id === normalized.id || attemptSeriesKey(item) === seriesKey);
  const existing = replaced.find(item => item.id === normalized.id) ?? replaced[0];
  const tagged = existing ? preserveReferenceDiagrams(normalized, existing) : normalized;
  const remaining = study.quizHistory.filter(item => item.id !== normalized.id && attemptSeriesKey(item) !== seriesKey);
  const history = normalizeQuizHistory([tagged, ...remaining], limit);
  const replacedCompleted = replaced.filter(item => !item.marking).length;
  const quizAttempts = Math.max(0, study.quizAttempts - replacedCompleted);
  if (tagged.marking) {
    return { ...study, quizAttempts, quizHistory: history };
  }
  return {
    ...study,
    lastAttempt: { correct: tagged.correct, total: tagged.total, completedAt: tagged.completedAt },
    quizAttempts: quizAttempts + 1,
    quizHistory: history,
  };
}


function sanitizeTree(value: unknown, depth = 0): CourseTreeNode[] | null {
  if (!Array.isArray(value) || depth > 12) return null;
  const nodes: CourseTreeNode[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const node = raw as Record<string, unknown>;
    if (typeof node.id !== "string" || typeof node.name !== "string" || typeof node.path !== "string") return null;
    if (node.kind === "folder") {
      const children = sanitizeTree(node.children, depth + 1);
      if (!children) return null;
      nodes.push({ kind: "folder", id: node.id, name: node.name, path: node.path, children });
    } else if (node.kind === "file") {
      if (typeof node.documentId !== "string") return null;
      nodes.push({ kind: "file", id: node.id, name: node.name, path: node.path, documentId: node.documentId });
    } else return null;
    if (nodes.length > 500) return null;
  }
  return nodes;
}

export async function getStudyWorkspace() {
  const saved = await getStudyRecord<StudyWorkspace>("workspace");
  if (!saved || !Array.isArray(saved.courses)) return EMPTY_WORKSPACE;
  return {
    id: "workspace" as const,
    courses: saved.courses.filter(course => course && typeof course.id === "string" &&
      typeof course.name === "string" && Array.isArray(course.documents))
      .map(course => ({
        id: course.id,
        name: course.name,
        documents: course.documents.filter(doc => doc && typeof doc.id === "string" && typeof doc.name === "string"),
        links: Array.isArray(course.links) ? course.links.filter((link): link is StudyLink =>
          !!link && typeof link.id === "string" && typeof link.name === "string" &&
          typeof link.url === "string" && normalizeCourseUrl(link.url) !== null) : [],
        ...(course.folder && typeof course.folder.name === "string" ?
          (() => {
            const tree = sanitizeTree(course.folder!.tree);
            return tree ? { folder: { name: course.folder!.name, tree } } : {};
          })() : {}),
      })),
  };
}

export function updateStudyWorkspace(update: (workspace: StudyWorkspace) => StudyWorkspace) {
  return updateStudyRecord<StudyWorkspace>("workspace", current => {
    if (current === undefined) return update(EMPTY_WORKSPACE);
    // A malformed saved workspace must never be replaced with an empty one.
    if (!Array.isArray(current.courses)) {
      throw new Error("Saved course data is invalid; refusing to overwrite it.");
    }
    return update(current);
  });
}

export async function getDocumentStudy(docId: string) {
  const saved = await getStudyRecord<DocumentStudy>(`document:${docId}`);
  if (!saved) return emptyDocumentStudy(docId);
  const legacy = (saved as DocumentStudy & { summary?: unknown }).summary;
  const parsed = normalizeSummarySections(saved.summaries);
  const summaries = parsed.length ? parsed : migrateSummarySections(normalizeSummary(legacy));
  const summaryIndex = Number.isInteger(saved.summaryIndex)
    ? Math.min(Math.max(0, saved.summaryIndex), Math.max(0, summaries.length - 1)) : 0;
  const quiz = Array.isArray(saved.quiz) ? saved.quiz.filter(isStudyQuestion) : [];
  const activeTest = storedActiveTest((saved as DocumentStudy & { activeTest?: unknown }).activeTest);
  return {
    id: `document:${docId}`,
    quiz,
    quizLimit: Number.isInteger(saved.quizLimit) ? Math.min(30, Math.max(1, saved.quizLimit)) : Math.min(30, Math.max(1, quiz.length || 8)),
    quizAttempts: Number.isInteger(saved.quizAttempts) ? Math.max(0, saved.quizAttempts) :
      (Array.isArray(saved.quizHistory) ?
        saved.quizHistory.filter(isTestAttempt).filter(item => !(item as TestAttempt).marking).length : 0),
    quizHistory: normalizeQuizHistory(saved.quizHistory),
    paper: isExamPaperValue(saved.paper) ? saved.paper : null,
    flashcards: Array.isArray(saved.flashcards) ? saved.flashcards.filter(isFlashcard) : [],
    summaries,
    summaryIndex,
    lastAttempt: saved.lastAttempt && Number.isFinite(saved.lastAttempt.correct) && Number.isFinite(saved.lastAttempt.total)
      ? saved.lastAttempt : null,
    activeTest,
  };
}

export function updateDocumentStudy(docId: string, update: (study: DocumentStudy) => DocumentStudy) {
  const id = `document:${docId}`;
  return updateStudyRecord<DocumentStudy>(id, current => {
    const raw = (current ?? {}) as DocumentStudy & { summary?: unknown };
    const parsed = normalizeSummarySections(raw.summaries);
    const summaries = parsed.length ? parsed : migrateSummarySections(normalizeSummary(raw.summary));
    const activeTest = storedActiveTest(current?.activeTest);
    const next = update({
      ...emptyDocumentStudy(docId),
      ...(current ?? emptyDocumentStudy(docId)),
      quiz: Array.isArray(current?.quiz) ? current.quiz.filter(isStudyQuestion) : [],
      quizLimit: Number.isInteger(current?.quizLimit) ? Math.min(30, Math.max(1, current!.quizLimit)) : 8,
      quizHistory: normalizeQuizHistory(current?.quizHistory),
      paper: isExamPaperValue(current?.paper) ? current.paper : null,
      flashcards: Array.isArray(current?.flashcards) ? current.flashcards.filter(isFlashcard) : [],
      summaries,
      summaryIndex: Number.isInteger(current?.summaryIndex) ? current!.summaryIndex : 0,
      activeTest,
    });
    const nextSummaries = normalizeSummarySections(next.summaries);
    return {
      ...next,
      summaries: nextSummaries,
      summaryIndex: Number.isInteger(next.summaryIndex)
        ? Math.min(Math.max(0, next.summaryIndex), Math.max(0, nextSummaries.length - 1)) : 0,
      activeTest: storedActiveTest(next.activeTest),
    };
  });
}

function normalizeSummary(value: unknown): SummaryLine[] {
  if (!Array.isArray(value)) return [];
  return value.map(line => {
    if (typeof line === "string") return { text: line, page: 1 };
    if (line && typeof line === "object" && typeof (line as SummaryLine).text === "string"
      && Number.isFinite((line as SummaryLine).page)) {
      return { text: (line as SummaryLine).text, page: (line as SummaryLine).page };
    }
    return null;
  }).filter((line): line is SummaryLine => line !== null);
}

function normalizeSummarySections(value: unknown): SummarySection[] {
  if (!Array.isArray(value)) return [];
  const sections: SummarySection[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const section = raw as Partial<SummarySection>;
    const startPage = Number(section.startPage);
    const endPage = Number(section.endPage);
    if (!Number.isInteger(startPage) || !Number.isInteger(endPage) || startPage < 1 || endPage < startPage) continue;
    sections.push({
      id: typeof section.id === "string" && section.id ? section.id : `summary-${startPage}-${endPage}`,
      startPage,
      endPage,
      lines: normalizeSummary(section.lines),
      updatedAt: Number.isFinite(section.updatedAt) ? Number(section.updatedAt) : 0,
      variant: Number.isFinite(section.variant) ? Math.max(0, Math.trunc(Number(section.variant))) : 0,
    });
  }
  return sections.sort((a, b) => a.startPage - b.startPage || a.endPage - b.endPage);
}

function isStudyQuestion(value: unknown): value is StudyQuestion {
  if (!value || typeof value !== "object") return false;
  const question = value as StudyQuestion;
  return typeof question.id === "string" && typeof question.prompt === "string" &&
    Array.isArray(question.choices) && question.choices.every(choice => typeof choice === "string") &&
    Number.isInteger(question.answer) && question.answer >= 0 && question.answer < question.choices.length &&
    typeof question.explanation === "string" && Number.isFinite(question.page) &&
    (question.hint === undefined || typeof question.hint === "string");
}


function isFlashcard(value: unknown): value is StudyFlashcard {
  if (!value || typeof value !== "object") return false;
  const card = value as StudyFlashcard;
  return typeof card.id === "string" && typeof card.front === "string" && typeof card.back === "string" &&
    Number.isFinite(card.page) && Number.isFinite(card.intervalDays) && Number.isFinite(card.dueAt) &&
    (card.hint === undefined || typeof card.hint === "string");
}

function isStudyActivity(value: unknown): value is StudyActivity {
  if (!value || typeof value !== "object") return false;
  const activity = value as StudyActivity;
  return typeof activity.id === "string" &&
    (activity.kind === "reading" || activity.kind === "quiz" || activity.kind === "exam" || activity.kind === "flashcard") &&
    typeof activity.docId === "string" && Number.isFinite(activity.at) &&
    Number.isFinite(activity.durationMs) && activity.durationMs >= 0 &&
    (activity.pages === undefined || Number.isFinite(activity.pages) && activity.pages >= 0) &&
    (activity.pageNumbers === undefined || Array.isArray(activity.pageNumbers) &&
      activity.pageNumbers.every(page => Number.isFinite(page) && page >= 1)) &&
    (activity.wordsRead === undefined || Number.isFinite(activity.wordsRead) && activity.wordsRead >= 0) &&
    (activity.readingMs === undefined || Number.isFinite(activity.readingMs) && activity.readingMs >= 0) &&
    (activity.correct === undefined || Number.isFinite(activity.correct)) &&
    (activity.total === undefined || Number.isFinite(activity.total)) &&
    (activity.remembered === undefined || typeof activity.remembered === "boolean") &&
    (activity.mode === undefined || isTestMode(activity.mode)) &&
    (activity.examType === undefined || isExamType(activity.examType)) &&
    (activity.criterionScores === undefined || Array.isArray(activity.criterionScores) && activity.criterionScores.every(isCriterionScore)) &&
    (activity.imageScoringCount === undefined || Number.isFinite(activity.imageScoringCount)) &&
    (activity.attemptId === undefined || typeof activity.attemptId === "string" && activity.attemptId.trim().length > 0) &&
    (activity.paperId === undefined || typeof activity.paperId === "string");
}

interface SourceSentence {
  text: string;
  page: number;
}

const stopWords = new Set([
  "about", "after", "again", "also", "among", "because", "before", "being", "between", "could", "does",
  "during", "each", "from", "have", "into", "more", "most", "other", "over", "same", "should", "some",
  "such", "than", "that", "their", "there", "these", "they", "this", "those", "through", "under", "using",
  "very", "which", "while", "where", "when", "with", "would", "your",
]);

function sourceSentences(text: string): SourceSentence[] {
  const pages = [...text.matchAll(/\[Page\s+(\d+)\]\s*([\s\S]*?)(?=\n\[Page\s+\d+\]|\s*$)/g)];
  const blocks = pages.length ? pages.map(match => ({ page: Number(match[1]), text: match[2] })) : [{ page: 1, text }];
  return blocks.flatMap(block => block.text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length >= 35 && sentence.split(/\s+/).length >= 6)
    .map(sentence => ({ text: sentence, page: block.page })));
}

function termsIn(text: string) {
  return [...new Set(text.match(/\b[a-zA-Z][a-zA-Z'-]{4,}\b/g) ?? [])]
    .filter(term => !stopWords.has(term.toLowerCase()));
}

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SUMMARY_WINDOW = 10;

export function summaryWindows(numPages: number, size = SUMMARY_WINDOW) {
  const pages = Math.max(1, Math.trunc(numPages));
  const step = Math.max(1, Math.trunc(size));
  const windows: { startPage: number; endPage: number }[] = [];
  for (let start = 1; start <= pages; start += step) {
    windows.push({ startPage: start, endPage: Math.min(pages, start + step - 1) });
  }
  return windows;
}

function termsSet(text: string) {
  return new Set(termsIn(text).map(term => term.toLowerCase()));
}

function jaccard(left: Set<string>, right: Set<string>) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const term of left) if (right.has(term)) shared++;
  return shared / (left.size + right.size - shared);
}

function trimSummaryLine(text: string) {
  const clean = text.trim();
  if (clean.length <= 280) return clean;
  const cut = clean.slice(0, 280);
  const boundary = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "), cut.lastIndexOf(", "));
  if (boundary >= 100) return cut.slice(0, boundary + 1).trim();
  return `${cut.replace(/\s+\S*$/, "").trim()}.`;
}

function pageTexts(text: string) {
  const pages = new Map<number, string>();
  const blocks = [...text.matchAll(/\[Page\s+(\d+)\]\s*([\s\S]*?)(?=\n\[Page\s+\d+\]|\s*$)/g)];
  if (!blocks.length) {
    pages.set(1, text);
    return pages;
  }
  for (const block of blocks) pages.set(Number(block[1]), block[2].trim());
  return pages;
}

function pageSummary(text: string, limit: number, variant: number) {
  const sentences = sourceSentences(text)
    .map((sentence, index) => ({ ...sentence, index, terms: termsSet(sentence.text) }))
    .filter(sentence => sentence.terms.size > 0);
  if (!sentences.length) return "";
  const frequencies = new Map<string, number>();
  for (const sentence of sentences) {
    for (const term of sentence.terms) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  }
  const ranked = sentences.map(sentence => {
    const terms = termsIn(sentence.text);
    const score = terms.reduce((sum, term) => sum + 1 / (frequencies.get(term.toLowerCase()) ?? 1), 0)
      / Math.sqrt(terms.length || 1);
    return { sentence, score };
  }).sort((a, b) => b.score - a.score || a.sentence.index - b.sentence.index);
  const first = ranked[Math.min(Math.abs(Math.trunc(variant)), Math.min(2, ranked.length - 1))];
  const chosen = [first];
  const max = Math.max(1, Math.min(limit, ranked.length));
  for (const candidate of ranked) {
    if (chosen.length >= max) break;
    if (chosen.some(item => item === candidate)) continue;
    const related = Math.max(...chosen.map(item => jaccard(candidate.sentence.terms, item.sentence.terms)), 0);
    if (related > 0) chosen.push(candidate);
  }
  return chosen
    .sort((a, b) => a.sentence.index - b.sentence.index)
    .map(item => item.sentence.text)
    .join(" ");
}

function continuesPrevious(previous: string, next: string) {
  const before = previous.trim();
  const after = next.trim();
  if (!before || !after) return false;
  if (/^(?:continued|cont['’]?d|cont\.)\b/i.test(after)) return true;
  if (/[.!?]["')\]]?$/.test(before)) return false;
  const first = after.match(/^[\s"'(\[]*([A-Za-z])/)?.[1];
  return !!first && first === first.toLowerCase();
}

/** Builds one summary line per page, linking pages that continue the same passage. */
export function buildSectionSummary(text: string, startPage: number, endPage: number, limit = 2, variant = 0) {
  const pages = pageTexts(text);
  const lines: SummaryLine[] = [];
  let previousText = "";
  for (let page = startPage; page <= endPage; page++) {
    const source = pages.get(page) ?? "";
    const summary = pageSummary(source, Math.max(1, limit), variant);
    const next = summary || "No readable text was found on this page.";
    const last = lines[lines.length - 1];
    if (last && summary && continuesPrevious(previousText, source)) {
      last.text = trimSummaryLine(`${last.text} ${next}`);
      last.endPage = page;
    } else {
      lines.push({ text: trimSummaryLine(next), page });
    }
    previousText = source;
  }
  return lines;
}
export function buildSummarySections(text: string, numPages: number, limit = 2, variant = 0): SummarySection[] {
  return summaryWindows(numPages).map(window => ({
    id: `summary-${window.startPage}-${window.endPage}`,
    startPage: window.startPage,
    endPage: window.endPage,
    lines: buildSectionSummary(text, window.startPage, window.endPage, limit, variant),
    updatedAt: Date.now(),
    variant,
  }));
}

export function ensureSummaryWindows(sections: SummarySection[], numPages: number): SummarySection[] {
  const byStart = new Map(sections.map(section => [section.startPage, section]));
  return summaryWindows(numPages).map(window => byStart.get(window.startPage) ?? {
    id: `summary-${window.startPage}-${window.endPage}`,
    startPage: window.startPage,
    endPage: window.endPage,
    lines: [],
    updatedAt: 0,
    variant: 0,
  });
}
export function migrateSummarySections(lines: (string | SummaryLine)[]): SummarySection[] {
  const groups = new Map<number, SummaryLine[]>();
  for (const line of normalizeSummary(lines)) {
    const start = Math.max(1, Math.floor((Math.max(1, line.page) - 1) / SUMMARY_WINDOW) * SUMMARY_WINDOW + 1);
    const list = groups.get(start) ?? [];
    list.push(line);
    groups.set(start, list);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([start, grouped]) => ({
    id: `summary-${start}-${start + SUMMARY_WINDOW - 1}`,
    startPage: start,
    endPage: start + SUMMARY_WINDOW - 1,
    lines: grouped.sort((a, b) => a.page - b.page),
    updatedAt: 0,
    variant: 0,
  }));
}
export function buildQuiz(text: string, limit = 8, summary: (string | SummaryLine)[] = []): StudyQuestion[] {
  const saved = summary.map(line => {
    const raw = typeof line === "string" ? line : line.text;
    return {
      page: typeof line === "string" ? Number(raw.match(/\[Page\s+(\d+)\]/)?.[1] ?? 1) : line.page,
      text: raw.replace(/\[Page\s+\d+\]/g, "").trim(),
    };
  }).filter(line => line.text.length >= 35);
  const sentences = [...saved, ...sourceSentences(text)];
  const allTerms = [...new Set(sentences.flatMap(sentence => termsIn(sentence.text)))];
  if (allTerms.length < 2) return [];
  const questions: StudyQuestion[] = [];
  const used = new Set<string>();

  for (const [index, sentence] of sentences.entries()) {
    const answerTerm = termsIn(sentence.text).find(term => allTerms.includes(term) && !used.has(term.toLowerCase()));
    if (!answerTerm) continue;
    const distractors = allTerms.filter(term => term.toLowerCase() !== answerTerm.toLowerCase())
      .sort((a, b) => Math.abs(a.length - answerTerm.length) - Math.abs(b.length - answerTerm.length))
      .slice(0, 3);
    const choices = [answerTerm, ...distractors];
    if (choices.length < 2) continue;
    const prompt = sentence.text.replace(new RegExp(`\\b${escapeRegex(answerTerm)}\\b`, "i"), "_____");
    questions.push({
      id: `q-${sentence.page}-${index}-${answerTerm.toLowerCase()}`,
      prompt: `Choose the term that completes this statement:\n${prompt}`,
      choices,
      answer: 0,
      explanation: sentence.text,
      page: sentence.page,
      hint: answerTerm,
    });
    used.add(answerTerm.toLowerCase());
    if (questions.length >= limit) break;
  }
  return questions;
}

const CARD_NOISE = new Set([
  "introduction", "overview", "summary", "conclusion", "background", "objectives", "objective",
  "learning", "terms", "term", "discussion", "references", "reference", "contents", "agenda",
  "notes", "note", "recap", "review", "chapter", "section", "unit", "lecture", "part",
  "figure", "figures", "table", "tables", "example", "examples", "process", "system",
  "students", "student", "this", "these", "those", "they", "there",
]);

function cleanCardText(text: string) {
  return text
    .replace(/^\s*(?:chapter|section|unit|lecture|part)\s+\d+(?:\.\d+)*\s*[:.\-–—]?\s*/i, "")
    .replace(/^\s*(?:introduction|overview|summary|conclusion|background|objectives?|learning objectives?|key terms?|discussion|references?|contents?|agenda|notes?|recap|review)\s*[:.\-–—]\s*/i, "")
    .replace(/^\s*(?:introduction|overview|summary|conclusion|background|objectives?|learning objectives?|key terms?|discussion|references?|contents?|agenda|notes?|recap|review)\s+(?=[A-Z])/i, "");
}
function cardFrom(sentence: SourceSentence, used: Set<string>): StudyFlashcard | null {
  const cleaned = cleanCardText(sentence.text);
  const firstWord = cleaned.match(/^[A-Za-z]+/)?.[0]?.toLowerCase() ?? "";
  if (CARD_NOISE.has(firstWord)) return null;
  const pattern = /^(.*?)\s+(?:is|are|means|refers to)\s+(.+)$/i;
  const match = cleaned.match(pattern);
  const candidates = termsIn(match ? match[1] : cleaned).filter(term => !CARD_NOISE.has(term.toLowerCase()));
  const term = (candidates[0] ?? "").replace(/[^A-Za-z0-9-]/g, "");
  if (!term || CARD_NOISE.has(term.toLowerCase()) || used.has(term.toLowerCase())) return null;
  const definition = (match ? match[2] : cleaned).replace(/[.;,:\s]+$/, "").trim().slice(0, 120);
  if (!definition) return null;
  used.add(term.toLowerCase());
  return {
    id: `f-${sentence.page}-${used.size}-${term.toLowerCase()}`,
    front: term,
    back: definition,
    page: sentence.page,
    hint: term,
    intervalDays: 0,
    dueAt: 0,
    reviews: 0,
  };
}

export function buildFlashcards(text: string, limit = 24, summary: (string | SummaryLine)[] = []): StudyFlashcard[] {
  const cards: StudyFlashcard[] = [];
  const used = new Set<string>();
  const fromSummary = summary.map(line => {
    const raw = typeof line === "string" ? line : line.text;
    return {
      page: typeof line === "string" ? Number(raw.match(/\[Page\s+(\d+)\]/)?.[1] ?? 1) : line.page,
      text: raw.replace(/\[Page\s+\d+\]/g, "").trim(),
    };
  })
    .filter(line => line.text.length >= 10)
    .sort((a, b) => a.page - b.page);
  for (const sentence of [...fromSummary, ...sourceSentences(text)]) {
    const card = cardFrom(sentence, used);
    if (card) cards.push(card);
    if (cards.length >= limit) break;
  }
  return cards;
}

export function buildSummary(text: string, limit = 5) {
  const pages = sourceSentences(text).map(sentence => sentence.page);
  const lastPage = Math.max(1, ...pages);
  return buildSectionSummary(text, 1, lastPage, Math.min(2, limit), 0);
}
