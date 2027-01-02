// @vitest-environment jsdom
import { act } from "react";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { ExamPaper, ExamQuestion, ScoreResult } from "./examSchema";
import { pagesFromDocumentText } from "./documentText";
import { achievementBand, achievementFor } from "./TestAchievementCard";
import type { ScoreRoute } from "./scoreRouting";
import type { ReferenceDiagramOutcome } from "./referenceDiagram";
import { appendQuizAttempt, emptyDocumentStudy, getDocumentStudy, getStudyActivities, recordStudyActivity, updateDocumentStudy, type TestAttempt } from "./study";
import {
  acceptsImageAnswer,
  answerLeadFor,
  buildTestHelpRequest,
  clampQuestionCount,
  clueForQuestion,
  criteriaForMode,
  explainFor,
  filterTestAttempts,
  parseTestPageRange,
  parseTestPages,
  scoreObjective,
  stripDuplicateAnswerLead,
  suggestedTestDurationSeconds,
  StudyTools,
  testLabels,
  type TestGenerationRequest,
  type TestReferenceDiagramRequest,
  type TestScoreOutcome,
  type TestScoreRequest,
} from "./StudyTools";

beforeAll(() => {
  Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mcq: ExamQuestion = {
  id: "question-1",
  kind: "mcq",
  section: "objective",
  prompt: "Which term is named in the passage?",
  page: 1,
  source: "The passage names Alpha.",
  marks: 1,
  options: ["Alpha", "Beta", "Gamma"],
  correctIndex: 0,
  explanation: "Alpha is the term used on page 1.",
};

const essay: ExamQuestion = {
  id: "question-2",
  kind: "essay",
  section: "theory",
  prompt: "Discuss the idea with examples.",
  page: 2,
  source: "The passage develops the idea.",
  marks: 20,
  explanation: "A full answer covers content, organisation, expression and mechanics.",
  criteria: ["Content", "Organisation", "Expression", "Mechanical Accuracy"],
  rubricId: "coem",
};

const objective: ExamQuestion = {
  id: "question-3",
  kind: "objective",
  section: "objective",
  prompt: "Name the process described in the passage.",
  page: 3,
  source: "The passage describes cell division.",
  marks: 1,
  answer: "Mitosis",
  explanation: "The passage names mitosis.",
};

const drawing: ExamQuestion = {
  id: "question-drawing",
  kind: "drawing",
  section: "practical",
  prompt: "Draw and label the animal cell.",
  page: 2,
  source: "The animal cell has a nucleus, membrane and cytoplasm.",
  marks: 20,
  explanation: "A labelled animal cell shows the nucleus inside the membrane.",
  rubricId: "drawing-biology",
  labelsRequired: true,
  imageAnswer: true,
};

const validDiagramSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect x="10" y="10" width="120" height="80" fill="none" stroke="black"/><text x="20" y="105">Nucleus</text></svg>';

function paperFor(questions: ExamQuestion[]): ExamPaper {
  return {
    id: "paper-test",
    mode: "quiz",
    examType: "basic",
    title: "Practice quiz",
    instructions: "Answer all questions.",
    questions,
    totalMarks: questions.reduce((sum, question) => sum + question.marks, 0),
    blueprint: { objective: questions.length, theory: 0, practical: 0 },
    generatedAt: 1,
    model: "test",
    reviewNotes: [],
  };
}

function attempt(overrides: Partial<TestAttempt> = {}): TestAttempt {
  return {
    id: "attempt-1",
    mode: "quiz",
    examType: "basic",
    questions: [mcq],
    answers: [0],
    correct: 1,
    total: 1,
    completedAt: 10,
    durationMs: 1000,
    criterionScores: [],
    scoreResults: [],
    modelAssisted: false,
    imageScoringCount: 0,
    sectionScores: {},
    ...overrides,
  };
}

describe("Test mode labels", () => {
  it("scopes every quiz action label to the quiz", () => {
    expect(testLabels("quiz")).toMatchObject({
      mode: "Practice quiz",
      start: "Start quiz",
      makeNew: "Make a new quiz",
      past: "Past quizzes",
      end: "End",
      cancel: "Cancel",
    });
  });

  it("scopes every exam action label to the examination", () => {
    expect(testLabels("exam")).toMatchObject({
      mode: "Practice examination",
      start: "Start examination",
      makeNew: "Make a new examination",
      past: "Past examinations",
      end: "End",
      cancel: "Cancel",
    });
  });
});

describe("test timer", () => {
  it("suggests duration from question types", () => {
    expect(suggestedTestDurationSeconds([])).toBe(300);
    expect(suggestedTestDurationSeconds([mcq, essay, { ...essay, id: "drawing", kind: "drawing" }])).toBe(45 + 360 + 300);
  });
});

describe("test page range", () => {
  it("parses pages, ranges and clamps them to the document (legacy input)", () => {
    expect(parseTestPages("1-3, 5, 2, 99", 4)).toEqual([1, 2, 3]);
    expect(parseTestPages("", 10)).toBeNull();
    expect(parseTestPages("abc", 10)).toBeNull();
    expect(parseTestPages("6-4", 10)).toBeNull();
  });

  it("treats both empty fields as the whole document", () => {
    expect(parseTestPageRange("", "", 10)).toBeNull();
    expect(parseTestPageRange("  ", "", 10)).toBeNull();
  });

  it("uses a single filled field as one page clamped to the document", () => {
    expect(parseTestPageRange("3", "", 5)).toEqual([3]);
    expect(parseTestPageRange("", "3", 5)).toEqual([3]);
    expect(parseTestPageRange("0", "", 5)).toEqual([1]);
    expect(parseTestPageRange("99", "", 5)).toEqual([5]);
    expect(parseTestPageRange("", "99", 5)).toEqual([5]);
  });

  it("builds an inclusive range clamped to the document", () => {
    expect(parseTestPageRange("2", "4", 5)).toEqual([2, 3, 4]);
    expect(parseTestPageRange("0", "99", 3)).toEqual([1, 2, 3]);
  });

  it("swaps reversed bounds before building the range", () => {
    expect(parseTestPageRange("4", "2", 5)).toEqual([2, 3, 4]);
    expect(parseTestPageRange("99", "1", 3)).toEqual([1, 2, 3]);
  });

  it("keeps only the selected page blocks in the test document", () => {
    const text = "[Page 1]\nfirst\n\n[Page 2]\nsecond\n\n[Page 3]\nthird\n\n";
    expect(pagesFromDocumentText(text, [2])).toBe("[Page 2]\nsecond\n\n");
    expect(pagesFromDocumentText(text, null)).toBe(text);
  });
});

describe("question count", () => {
  it("clamps the shared input to the blueprint bounds", () => {
    expect(clampQuestionCount("quiz", "basic", 0)).toBe(1);
    expect(clampQuestionCount("quiz", "basic", 99)).toBe(30);
    expect(clampQuestionCount("exam", "standard", 99)).toBe(30);
  });

  it("caps entrance papers at fifteen questions", () => {
    expect(clampQuestionCount("exam", "basic", 40)).toBe(15);
    expect(clampQuestionCount("exam", "basic", 3)).toBe(5);
  });
});

describe("attempt filtering", () => {
  it("keeps only the active mode and examination type", () => {
    const attempts = [
      attempt(),
      attempt({ id: "exam-basic", mode: "exam", examType: "basic" }),
      attempt({ id: "exam-standard", mode: "exam", examType: "standard" }),
    ];
    expect(filterTestAttempts(attempts, "quiz").map(item => item.id)).toEqual(["attempt-1"]);
    expect(filterTestAttempts(attempts, "exam", "basic").map(item => item.id)).toEqual(["exam-basic"]);
    expect(filterTestAttempts(attempts, "exam", "standard").map(item => item.id)).toEqual(["exam-standard"]);
  });
});

describe("test achievement bands", () => {
  it("maps every score band to its metal, grade and classification", () => {
    expect(achievementBand(100)).toMatchObject({ tier: "platinum", grade: "A+", classification: "Distinction" });
    expect(achievementBand(95)).toMatchObject({ tier: "platinum", grade: "A+", classification: "Distinction" });
    expect(achievementBand(94)).toMatchObject({ tier: "gold", grade: "A+", classification: "Distinction" });
    expect(achievementBand(90)).toMatchObject({ tier: "gold", grade: "A+", classification: "Distinction" });
    expect(achievementBand(89)).toMatchObject({ tier: "silver", grade: "A", classification: "Distinction" });
    expect(achievementBand(80)).toMatchObject({ tier: "silver", grade: "A", classification: "Distinction" });
    expect(achievementBand(79)).toMatchObject({ tier: "bronze", grade: "B", classification: "Merit" });
    expect(achievementBand(70)).toMatchObject({ tier: "bronze", grade: "B", classification: "Merit" });
    expect(achievementBand(69)).toMatchObject({ tier: "steel", grade: "C", classification: "Pass" });
    expect(achievementBand(60)).toMatchObject({ tier: "steel", grade: "C", classification: "Pass" });
    expect(achievementBand(59)).toMatchObject({ tier: "slate", grade: "F", classification: "Needs work" });
    expect(achievementBand(0)).toMatchObject({ tier: "slate", grade: "F", classification: "Needs work" });
  });

  it("summarises total marks and each recorded section", () => {
    const result = achievementFor(attempt({
      mode: "exam",
      examType: "standard",
      correct: 8,
      total: 10,
      sectionScores: {
        objective: { correct: 6, total: 8 },
        theory: { correct: 2, total: 2 },
      },
    }));
    expect(result.band).toMatchObject({ tier: "silver", grade: "A", classification: "Distinction" });
    expect(result.kindLabel).toBe("Exam accomplishment");
    expect(result.metrics).toEqual([
      expect.objectContaining({ id: "total", label: "Total Score", correct: 8, total: 10, percent: 80, value: "80%" }),
      expect.objectContaining({ id: "objective", label: "Objective", correct: 6, total: 8, percent: 75, value: "6/8" }),
      expect.objectContaining({ id: "theory", label: "Theory", correct: 2, total: 2, percent: 100, value: "2/2" }),
    ]);
  });

  it("derives section marks for older attempts without stored section scores", () => {
    const result = achievementFor(attempt({
      questions: [mcq, objective],
      answers: [0, "Mitosis"],
      correct: 2,
      total: 2,
      sectionScores: {},
    }));
    expect(result.band.tier).toBe("platinum");
    expect(result.kindLabel).toBe("Quiz accomplishment");
    expect(result.metrics).toEqual([
      expect.objectContaining({ id: "total", value: "100%" }),
      expect.objectContaining({ id: "objective", label: "Objective", correct: 2, total: 2, value: "2/2" }),
    ]);
  });
});

describe("marking criteria", () => {
  it("explains objective-only marking for quizzes and entrance papers", () => {
    for (const [mode, examType] of [["quiz", "basic"], ["exam", "basic"]] as const) {
      const result = criteriaForMode(mode, examType);
      expect(result.rubrics).toEqual([]);
      expect(result.note).toContain("objective");
    }
  });

  it("lists the written and drawing rubrics for a standard paper", () => {
    const result = criteriaForMode("exam", "standard", paperFor([mcq, essay]));
    const ids = result.rubrics.map(rubric => rubric.id);
    expect(ids).toContain("coem");
    expect(ids).toContain("theory-short");
    expect(ids).toContain("drawing-biology");
    expect(result.note).toContain("Image answers");
  });
});

describe("Explain and Continue in Ask AI", () => {
  it("explains a quiz answer with its hint and page", () => {
    const detail = explainFor({ id: "q", prompt: "p", choices: ["A", "B"], answer: 1, explanation: "Because.", page: 7, hint: "B" });
    expect(detail).toMatchObject({ answer: "B", explanation: "Because.", page: 7 });
  });

  it("shows the green answer lead before the explanation and strips a duplicate model lead", () => {
    const question = { ...mcq, explanation: "The correct answer is A - Alpha. Alpha is named in the passage." };
    const detail = explainFor(question);
    expect(detail.lead).toBe("The correct answer is A — Alpha.");
    expect(detail.explanation).toBe("Alpha is named in the passage.");
    expect(stripDuplicateAnswerLead(mcq, "The correct answer is B. Alpha is named in the passage."))
      .toBe("The correct answer is B. Alpha is named in the passage.");
    expect(explainFor({ ...mcq, explanation: "The correct answer is Beta. Alpha is named in the passage." }).explanation)
      .toBe("The correct answer is Beta. Alpha is named in the passage.");
  });

  it("uses the stored key for true/false, objective and local quiz leads and omits open-item leads", () => {
    expect(answerLeadFor({ ...mcq, kind: "truefalse", correctBoolean: false })).toBe("The correct answer is False.");
    expect(answerLeadFor(objective)).toBe("The correct answer is Mitosis.");
    expect(answerLeadFor(essay)).toBe("");
    expect(answerLeadFor({ id: "q", prompt: "p", choices: ["Alpha", "Beta"], answer: 1, explanation: "Because.", page: 1 }))
      .toBe("The correct answer is Beta.");
    expect(answerLeadFor({ ...mcq, options: ["", "Beta"] })).toBe("The correct answer is A.");
  });

  it("adds criterion marks and the model note to an exam explanation", () => {
    const score: ScoreResult = {
      questionId: essay.id,
      rubricId: "coem",
      criterionScores: [{ id: "coem-content", label: "Content", marks: 8, max: 10, evidence: "Good detail" }],
      total: 8,
      max: 10,
      confidence: "high",
      needsReview: false,
      note: "Add more organisation.",
    };
    const detail = explainFor(essay, score);
    expect(detail.criteria.join(" ")).toContain("8/10");
    expect(detail.explanation).toContain("Add more organisation.");
    expect(detail.page).toBe(2);
  });
});

describe("inline test help prompt", () => {
  const score = (overrides: Partial<ScoreResult> = {}): ScoreResult => ({
    questionId: essay.id,
    rubricId: "coem",
    criterionScores: [{ id: "coem-content", label: "Content", marks: 8, max: 10, evidence: "Good detail" }],
    total: 8,
    max: 20,
    confidence: "high",
    needsReview: true,
    note: "Add more organisation.",
    ...overrides,
  });

  it("grounds a reviewed written answer in marks, rubric, notes and the page", () => {
    const request = buildTestHelpRequest({
      question: essay, index: 1, questionCount: 3, mode: "exam", examType: "standard",
      answer: "A typed essay", paper: paperFor([mcq, essay]), attempt: attempt({
        mode: "exam", examType: "standard", questions: [mcq, essay], answers: [0, "A typed essay"],
        scoreResults: [score()], correct: 8, total: 21,
      }),
    });
    expect(request.prompt).toContain("Practice examination (exam), Standard examination");
    expect(request.prompt).toContain("Question: 2 of 3");
    expect(request.prompt).toContain("Question kind: essay");
    expect(request.prompt).toContain("Typed: A typed essay");
    expect(request.prompt).toContain("Content: 8/10 — Good detail");
    expect(request.prompt).toContain("Add more organisation.");
    expect(request.prompt).toContain("8/20");
    expect(request.prompt).toContain("Rubric criteria:");
    expect(request.prompt).toContain("page 2");
    expect(request.prompt).toContain("Overall test result: 8/21 marks");
    expect(request.document.text).toContain("Discuss the idea with examples.");
  });

  it("tells the model when a written answer is not yet marked", () => {
    const request = buildTestHelpRequest({
      question: essay, index: 1, mode: "exam", examType: "standard", answer: "A draft answer",
    });
    expect(request.prompt).toContain("Credit result: Not yet marked.");
    expect(request.prompt).toContain("do not invent a mark");
  });

  it("calls out a mismatch when a wrong option was credited as correct", () => {
    const mismatch = score({ questionId: mcq.id, rubricId: "coem", total: 1, max: 1 });
    const request = buildTestHelpRequest({
      question: mcq, index: 0, mode: "exam", examType: "standard", answer: 1,
      attempt: attempt({ mode: "exam", examType: "standard", answers: [1], scoreResults: [mismatch], correct: 1, total: 1 }),
    });
    expect(request.prompt).toContain("Selected B. Beta");
    expect(request.prompt).toContain("Correct answer/key: A. Alpha");
    expect(request.prompt).toContain("MISMATCH: the selected answer does not match the answer key but was credited as correct.");
    expect(request.prompt).toContain("recorded mark may need review");
  });

  it("asks for warm learner-facing coaching instead of a verdict", () => {
    const request = buildTestHelpRequest({
      question: mcq, index: 0, mode: "exam", examType: "standard", answer: 1,
    });
    expect(request.prompt).toContain("friendly");
    expect(request.prompt).not.toContain("selected answer is correct or wrong");
    expect(request.prompt).toContain("Your answer ... is wrong because");
    expect(request.prompt).toContain("common mix-up");
  });

  it("reads typed, true/false, and image answers without inventing a score", () => {
    expect(buildTestHelpRequest({
      question: { ...mcq, kind: "truefalse", correctBoolean: false }, index: 0,
      mode: "exam", examType: "standard", answer: true,
    }).prompt).toContain("Selected True.");
    const image = buildTestHelpRequest({
      question: essay, index: 0, mode: "exam", examType: "standard",
      answer: { dataUrl: "data:image/png;base64,abc", text: "Labelled diagram" },
    });
    expect(image.prompt).toContain("Image answer attached with typed notes: Labelled diagram");
  });
});

describe("objective scoring", () => {
  it("scores MCQ, true/false and short objective answers deterministically", () => {
    expect(scoreObjective(mcq, 0)).toBe(true);
    expect(scoreObjective(mcq, 1)).toBe(false);
    expect(scoreObjective({ ...mcq, kind: "truefalse", correctBoolean: true }, true)).toBe(true);
    expect(scoreObjective({ ...mcq, kind: "objective", answer: " Mitosis " }, "mitosis.")).toBe(true);
    expect(scoreObjective(essay, "a long essay")).toBe(false);
  });
});

describe("image answers", () => {
  it("allows images only on written and drawing items in a standard exam", () => {
    expect(acceptsImageAnswer({ ...essay, kind: "essay" }, "exam", "standard")).toBe(true);
    expect(acceptsImageAnswer({ ...essay, kind: "theory" }, "exam", "standard")).toBe(true);
    expect(acceptsImageAnswer({ ...essay, kind: "drawing" }, "exam", "standard")).toBe(true);
    expect(acceptsImageAnswer(mcq, "exam", "standard")).toBe(false);
    expect(acceptsImageAnswer({ ...mcq, kind: "truefalse" }, "exam", "standard")).toBe(false);
    expect(acceptsImageAnswer({ ...mcq, kind: "objective" }, "exam", "standard")).toBe(false);
    expect(acceptsImageAnswer(essay, "exam", "basic")).toBe(false);
    expect(acceptsImageAnswer(essay, "quiz", "basic")).toBe(false);
  });
});

let root: Root;
let container: HTMLElement;
let onGenerateTest: ReturnType<typeof vi.fn<(request: TestGenerationRequest, onPartial?: (paper: ExamPaper | null) => void) => Promise<ExamPaper | null>>>;
let onCancelGeneration: ReturnType<typeof vi.fn<() => void>>;
interface StubAiEvent { id: string; type: string; text?: string; message?: string }
interface StubAiRequest {
  id: string; provider: string; model: string;
  messages: { role: string; content: string }[];
  document: { name: string; text: string; truncated: boolean; recognized: boolean };
}
let aiListeners: Set<(event: StubAiEvent) => void>;
let aiRequests: StubAiRequest[];
let aiCancelled: string[];
let createdObjectUrls: { url: string; blob: Blob }[];
let revokedObjectUrls: string[];

beforeEach(() => {
  createdObjectUrls = [];
  revokedObjectUrls = [];
  let objectUrlCount = 0;
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: vi.fn((blob: Blob) => {
      const url = `blob:test-${++objectUrlCount}`;
      createdObjectUrls.push({ url, blob });
      return url;
    }),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: vi.fn((url: string) => { revokedObjectUrls.push(url); }),
  });
  localStorage.setItem("margin:ai-mode", "online");
  localStorage.setItem("margin:ai-provider", "gemini");
  localStorage.setItem("margin:ai-gemini-mode", "api");
  aiListeners = new Set();
  aiRequests = [];
  aiCancelled = [];
  (window as unknown as { marginDesktop: unknown }).marginDesktop = { ai: {
    onEvent: (callback: (event: StubAiEvent) => void) => {
      aiListeners.add(callback);
      return () => { aiListeners.delete(callback); };
    },
    ask: async (request: StubAiRequest) => { aiRequests.push(request); return true; },
    cancel: async (id: string) => { aiCancelled.push(id); return true; },
    localStatus: async () => [],
    visionDescribe: async () => ({ ok: false }),
  } };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onGenerateTest = vi.fn(async () => paperFor([mcq]));
  onCancelGeneration = vi.fn();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  localStorage.clear();
  delete (window as unknown as { marginDesktop?: unknown }).marginDesktop;
});

const emitAi = async (id: string, type: string, extra: Partial<StubAiEvent> = {}) => {
  await act(async () => {
    for (const listener of [...aiListeners]) listener({ id, type, ...extra });
  });
};

const mounting = async (
  generationRequest: { tab: "quiz" | "exam"; id: number; examType?: "basic" | "standard" } | null,
  options: {
    docId?: string; persist?: boolean; paper?: ExamPaper; generationProgress?: number | null;
    tab?: "quiz" | "flashcards" | "summary";
    onScoreItem?: (request: TestScoreRequest) => Promise<TestScoreOutcome>;
    onGenerateReferenceDiagram?: (request: TestReferenceDiagramRequest) => Promise<ReferenceDiagramOutcome>;
    resolveScoreRoutes?: (question: ExamQuestion) => ScoreRoute[];
    imageScoringSupported?: boolean;
    referenceDiagramReady?: boolean;
    onOpenModels?: () => void;
    generate?: (request: TestGenerationRequest, onPartial?: (paper: ExamPaper | null) => void) => Promise<ExamPaper | null>;
  } = {},
) => {
  onGenerateTest.mockClear();
  onGenerateTest.mockImplementation(options.generate ?? (async () => options.paper ?? paperFor([mcq])));
  onCancelGeneration.mockClear();
  await act(async () => {
    root.render(createElement(StudyTools, {
      pdf: { numPages: 3 } as never,
      docId: options.docId ?? "doc-1",
      docName: "Notes",
      tab: options.tab ?? "quiz",
      onGoToPage: vi.fn(),
      onRecognizeText: vi.fn(),
      generationRequest,
      generationProgress: options.generationProgress ?? null,
      onGenerateTest,
      onCancelGeneration,
      onScoreItem: options.onScoreItem ?? (async () => ({ ok: false, error: "No scorer configured." })),
      onGenerateReferenceDiagram: options.onGenerateReferenceDiagram,
      resolveScoreRoutes: options.resolveScoreRoutes,
      imageScoringSupported: options.imageScoringSupported ?? false,
      referenceDiagramReady: options.referenceDiagramReady ?? true,
      onOpenModels: options.onOpenModels,
      persist: options.persist ?? false,
    }));
  });
};

const button = (text: string) => [...container.querySelectorAll("button")].find(node => node.textContent?.includes(text));
const dialogButton = (text: string) => [...document.body.querySelectorAll("button")].find(node => node.textContent?.includes(text));
const click = async (node: Element | undefined) => { if (!node) throw new Error("Button not found"); await act(async () => { (node as HTMLButtonElement).click(); }); };
const typeInto = async (node: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(node, value);
  await act(async () => { node.dispatchEvent(new Event("input", { bubbles: true })); });
};
const setPageInput = async (label: "From page" | "To page", value: string) => {
  const input = container.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
  if (!input) throw new Error(`Input ${label} not found`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const pageInput = (label: "From page" | "To page") => container.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
const typeCharacterByCharacter = async (value: string) => {
  for (const character of value) {
    const textarea = container.querySelector("textarea");
    if (!textarea) throw new Error("Answer textarea not found");
    await typeInto(textarea, `${textarea.value}${character}`);
  }
};
const settle = async () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }
};
const reopenStudyTools = async (docId: string, options: Parameters<typeof mounting>[1] = {}) => {
  act(() => root.unmount());
  container.remove();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await mounting(null, { docId, persist: true, ...options });
  await settle();
};

describe("quiz hints", () => {
  it("masks the answer from a written clue", () => {
    expect(clueForQuestion({ ...mcq, hint: "The term on page 1 is Alpha." }))
      .toBe("The term on page 1 is ____.");
  });

  it("never uses the source extract as a clue", () => {
    expect(clueForQuestion({ ...mcq, source: "The answer is counter." }))
      .toMatch(/match the prompt to the source text/);
  });
});

describe("Test surface", () => {
  it("lets a quiz start after three streamed questions and appends later ones", async () => {
    const three = [mcq, essay, objective];
    const five = [
      ...three,
      { ...objective, id: "question-4", prompt: "Name the fourth passage term.", source: "The passage names Delta." },
      { ...objective, id: "question-5", prompt: "Name the fifth passage term.", source: "The passage names Epsilon." },
    ];
    let emit: (paper: ExamPaper | null) => void = () => {};
    let finish: (paper: ExamPaper) => void = () => {};
    await mounting({ tab: "quiz", id: 1 }, {
      generationProgress: 42,
      generate: async (_request, onPartial) => {
        emit = onPartial ?? (() => {});
        return new Promise<ExamPaper>(resolve => { finish = resolve; });
      },
    });
    await act(async () => { emit(paperFor(three)); });
    expect(container.textContent).toContain("Generating your quiz: 42%.");
    expect(container.textContent).toContain("You can start now");
    expect(button("Start quiz")?.disabled).toBe(false);
    await click(button("Start quiz"));
    expect(container.textContent).toContain(mcq.prompt);
    await act(async () => { emit(paperFor(five)); });
    expect(container.textContent).toContain("Generating your quiz: 63%.");
    expect(container.textContent).toContain("Question 1 of 5");
    await act(async () => { finish(paperFor(five)); });
    expect(container.textContent).toContain("Question 1 of 5");
  });

  it("lets an examination start after three streamed questions", async () => {
    const examPaper = (questions: ExamQuestion[]): ExamPaper => ({
      ...paperFor(questions),
      mode: "exam",
      examType: "standard",
      title: "Practice examination",
    });
    let emit: (paper: ExamPaper | null) => void = () => {};
    await mounting({ tab: "exam", id: 1, examType: "standard" }, {
      generationProgress: 47,
      generate: async (_request, onPartial) => {
        emit = onPartial ?? (() => {});
        return new Promise<ExamPaper>(() => {});
      },
    });
    await act(async () => { emit(examPaper([mcq, essay, objective])); });
    expect(container.textContent).toContain("Generating your examination: 47%.");
    expect(container.textContent).toContain("You can start now");
    expect(button("Start examination")?.disabled).toBe(false);
    await click(button("Start examination"));
    expect(container.textContent).toContain(mcq.prompt);
  });

  it("shows a mode toggle on the same row and page controls", async () => {
    await mounting(null);
    expect(container.querySelector("h2")).toBeFalsy();
    expect(container.querySelector(".study-tool-title .study-mode-toggle")).toBeTruthy();
    expect(button("Practice quiz")).toBeTruthy();
    expect(button("Practice examination")).toBeTruthy();
    expect(pageInput("From page").getAttribute("placeholder")).toBe("1");
    expect(pageInput("To page").getAttribute("placeholder")).toBe("3");
    expect(button("all")).toBeTruthy();
    expect(button("Marking criteria")).toBeFalsy();
    expect(button("Make a new quiz")).toBeTruthy();
  });

  it("scopes the actions when the examination toggle is chosen", async () => {
    await mounting(null);
    await click(button("Practice examination"));
    expect(button("Make a new examination")).toBeTruthy();
    expect(button("Entrance (basic)")).toBeTruthy();
    expect(button("Standard")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Make a new quiz");
  });

  it("sends only the chosen page range when generating a quiz", async () => {
    await mounting(null);
    await setPageInput("From page", "2");
    await setPageInput("To page", "3");
    await click(button("Make a new quiz"));
    expect(onGenerateTest.mock.calls[0][0].pages).toEqual([2, 3]);
  });

  it("clamps and swaps the page range before generating a quiz", async () => {
    await mounting(null);
    await setPageInput("From page", "9");
    await setPageInput("To page", "1");
    await click(button("Make a new quiz"));
    expect(onGenerateTest.mock.calls[0][0].pages).toEqual([1, 2, 3]);
  });

  it("sends null pages for the whole document", async () => {
    await mounting(null);
    await click(button("Make a new quiz"));
    expect(onGenerateTest.mock.calls[0][0].pages).toBeNull();
  });

  it("clears both page fields with the all button", async () => {
    await mounting(null);
    await setPageInput("From page", "2");
    await setPageInput("To page", "3");
    await click(button("all"));
    expect(pageInput("From page").value).toBe("");
    expect(pageInput("To page").value).toBe("");
    await click(button("Make a new quiz"));
    expect(onGenerateTest.mock.calls[0][0].pages).toBeNull();
  });

  it("sends the chosen page range when generating an examination", async () => {
    await mounting(null);
    await click(button("Practice examination"));
    await setPageInput("From page", "2");
    await setPageInput("To page", "3");
    await click(button("Make a new examination"));
    expect(onGenerateTest.mock.calls[0][0].pages).toEqual([2, 3]);
    expect(onGenerateTest.mock.calls[0][0].mode).toBe("exam");
  });

  it("keeps a usable partial paper when generation fails with a provider error", async () => {
    let emit: (paper: ExamPaper | null) => void = () => {};
    let fail: (error: Error) => void = () => {};
    await mounting({ tab: "quiz", id: 1 }, {
      generate: async (_request, onPartial) => {
        emit = onPartial ?? (() => {});
        return new Promise<ExamPaper>((_resolve, reject) => { fail = reject; });
      },
    });
    await act(async () => { emit(paperFor([mcq, essay, objective])); });
    expect(button("Start quiz")?.disabled).toBe(false);
    await act(async () => { fail(new Error("The response was cut off by the model's output limit.")); });
    await settle();
    expect(container.textContent).toContain("Generation stopped after 3 questions. You can still take this paper.");
    expect(container.textContent).not.toContain("Couldn't generate a paper:");
    expect(button("Start quiz")?.disabled).toBe(false);
  });

  it("shows a Cancel button with the current percentage and keeps a partial paper after cancel", async () => {
    let emit: (paper: ExamPaper | null) => void = () => {};
    let finish: (paper: ExamPaper | null) => void = () => {};
    await mounting({ tab: "quiz", id: 1 }, {
      generationProgress: 42,
      generate: async (_request, onPartial) => {
        emit = onPartial ?? (() => {});
        return new Promise<ExamPaper | null>(resolve => { finish = resolve; });
      },
    });
    await act(async () => { emit(paperFor([mcq, essay, objective])); });
    expect(button("Writing paper.")).toBeFalsy();
    const cancel = button("Cancel 42%");
    expect(cancel?.hasAttribute("disabled")).toBe(false);
    onCancelGeneration.mockImplementation(() => finish(null));
    await click(cancel);
    expect(onCancelGeneration).toHaveBeenCalledTimes(1);
    await settle();
    expect(container.textContent).toContain("Generation cancelled after 3 questions. You can still take this paper.");
    expect(container.textContent).not.toContain("Couldn't generate a paper:");
    expect(button("Start quiz")?.disabled).toBe(false);
    await mounting(null);
    expect(button("Cancel 42%")).toBeFalsy();
  });

  it("cancels before any questions arrive and ignores a late paper", async () => {
    let emit: (paper: ExamPaper | null) => void = () => {};
    let finish: (paper: ExamPaper | null) => void = () => {};
    await mounting({ tab: "quiz", id: 1 }, {
      generate: async (_request, onPartial) => {
        emit = onPartial ?? (() => {});
        return new Promise<ExamPaper | null>(resolve => { finish = resolve; });
      },
    });
    const cancel = button("Cancel");
    expect(cancel?.hasAttribute("disabled")).toBe(false);
    await click(cancel);
    expect(onCancelGeneration).toHaveBeenCalledTimes(1);
    await act(async () => { emit(paperFor([mcq, essay, objective])); });
    await act(async () => { finish(paperFor([mcq, essay, objective])); });
    await settle();
    expect(container.textContent).toContain("Generation cancelled.");
    expect(container.textContent).not.toContain("Couldn't generate a paper:");
    expect(button("Start quiz")).toBeFalsy();
    expect(button("Make a new quiz")).toBeTruthy();
    expect(button("Cancel")).toBeFalsy();
  });

  it("shows the real generation reason and restarts on Retry", async () => {
    await mounting(null);
    onGenerateTest.mockImplementationOnce(async () => { throw new Error("Expected 5 questions, got 2"); });
    await click(button("Make a new quiz"));
    await settle();
    expect(container.textContent).toContain("Expected 5 questions, got 2");
    const retry = button("Retry");
    expect(retry?.hasAttribute("disabled")).toBe(false);
    let finish!: (value: ExamPaper) => void;
    onGenerateTest.mockImplementationOnce(() => new Promise<ExamPaper>(resolve => { finish = resolve; }));
    await click(retry);
    expect(onGenerateTest).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Generating your quiz");
    expect(button("Retry")?.hasAttribute("disabled")).toBe(true);
    await act(async () => { finish(paperFor([mcq])); });
    await settle();
    expect(container.textContent).not.toContain("Expected 5 questions, got 2");
    expect(button("Start quiz")).toBeTruthy();
  });

  it("replaces the mode toggle with an adjustable timer while the test runs", async () => {
    await mounting({ tab: "quiz", id: 1 });
    await click(button("Start quiz"));
    expect(container.querySelector(".study-tool-title .study-mode-toggle")).toBeFalsy();
    expect(container.querySelector(".study-test-timer")).toBeTruthy();
    expect(container.querySelector('input[aria-label="Timer minutes"]')).toBeTruthy();
    const pause = container.querySelector('[aria-label="Pause timer"]') as HTMLButtonElement;
    expect(pause).toBeTruthy();
    await click(pause);
    expect(container.querySelector('[aria-label="Resume timer"]')).toBeTruthy();
  });

  it("keeps the hint closed before answering and puts Ask AI in the answer explanation", async () => {
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([mcq, objective]) });
    await click(button("Start quiz"));
    expect(container.textContent).toContain("Which term is named in the passage?");
    expect(button("Hint")).toBeTruthy();
    expect(container.textContent).not.toContain("The passage names Alpha.");
    await click(button("Hint"));
    expect(container.textContent).toContain("Look again at page 1");
    expect(container.textContent).not.toContain("The passage names Alpha.");
    expect(button("See P1.")).toBeTruthy();
    expect(button("Ask AI")).toBeFalsy();
    expect(button("Next")).toBeFalsy();
    await click(button("Alpha"));
    expect(container.textContent).toContain("Alpha is the term used on page 1.");
    const feedback = container.querySelector(".study-feedback");
    const lead = feedback?.querySelector(".study-answer-lead");
    expect(lead?.textContent).toBe("The correct answer is A — Alpha.");
    expect(lead?.nextElementSibling?.textContent).toContain("Explanation:");
    expect(button("Ask AI")).toBeTruthy();
    expect(button("Next")?.className).toContain("study-next-button");
    expect(button("Next")?.textContent?.trim()).toBe("Next");
    expect(container.textContent).not.toContain("Next question");
    expect(button("Explain · page 1")).toBeFalsy();
    expect(button("Continue in Ask AI")).toBeFalsy();
    await click(button("Ask AI"));
    await settle();
    expect(container.querySelector(".inline-test-help")).toBeTruthy();
    expect(aiRequests).toHaveLength(1);
    expect(aiRequests[0].messages[0].content).toContain("Which term is named in the passage?");
    expect(aiRequests[0].messages[0].content).toContain("Selected A. Alpha");
    expect(aiRequests[0].document.text).toContain("Alpha is the term used on page 1.");
    expect(container.textContent).toContain("Thinking");
  });

  it("highlights the correct MCQ option after a wrong answer and keeps the wrong selection red", async () => {
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([mcq]) });
    await click(button("Start quiz"));
    const choices = [...container.querySelectorAll(".study-choices button")];
    expect(choices.some(node => node.classList.contains("correct"))).toBe(false);
    await click(choices[1]);
    expect(choices[0].classList.contains("correct")).toBe(true);
    expect(choices[1].classList.contains("wrong")).toBe(true);
    expect(container.querySelector(".study-feedback")?.classList.contains("wrong")).toBe(true);
  });

  it("highlights the correct true/false option after a wrong answer", async () => {
    const trueFalse: ExamQuestion = { ...mcq, kind: "truefalse", correctBoolean: false, answer: undefined };
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([trueFalse]) });
    await click(button("Start quiz"));
    const choices = [...container.querySelectorAll(".study-choices button")];
    expect(choices.some(node => node.classList.contains("correct"))).toBe(false);
    await click(choices[0]);
    expect(choices[1].classList.contains("correct")).toBe(true);
    expect(choices[0].classList.contains("wrong")).toBe(true);
  });

  it("shows no correct-answer lead in feedback for a written item", async () => {
    const written = { ...essay, id: "question-written-feedback", marks: 5 };
    await mounting({ tab: "exam", id: 1 }, {
      paper: { ...paperFor([written]), mode: "exam", examType: "standard", blueprint: { objective: 0, theory: 1, practical: 0 } },
    });
    await click(button("Start examination"));
    const area = container.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(area, "My written answer");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(container.querySelector(".study-feedback .study-answer-lead")).toBeNull();
  });

  it("uses the stated explanation to repair an off-by-one MCQ key before marking", async () => {
    const binary = {
      ...mcq,
      id: "question-binary",
      prompt: "A binary number system uses ____ as its base.",
      options: ["10", "8", "2", "4"],
      correctIndex: 3,
      source: "The binary number system uses base 2.",
      explanation: "The binary number system uses base 2.",
    };
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([binary]) });
    await click(button("Start quiz"));
    const choices = [...container.querySelectorAll(".study-choices button")];
    await click(choices[2]);
    const marked = [...container.querySelectorAll(".study-choices button")]
      .filter(node => node.classList.contains("correct") || node.classList.contains("wrong"));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toBe(choices[2]);
    expect(marked[0].classList.contains("correct")).toBe(true);
    expect(container.querySelector(".study-feedback")?.classList.contains("correct")).toBe(true);
  });

  it("shows the next question's own clue", async () => {
    const first = { ...mcq, hint: "Focus on the term on page 1." };
    const second = { ...objective, hint: "Focus on the process on page 3." };
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([first, second]) });
    await click(button("Start quiz"));
    await click(button("Hint"));
    expect(container.textContent).toContain("Focus on the term on page 1.");
    await click(button("Alpha"));
    await click(button("Next"));
    await settle();
    await click(button("Hint"));
    expect(container.textContent).toContain("Focus on the process on page 3.");
    expect(container.textContent).not.toContain("Focus on the term on page 1.");
  });

  it("closes the hint when the next question appears", async () => {
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([mcq, objective]) });
    await click(button("Start quiz"));
    await click(button("Hint"));
    expect(container.textContent).toContain("Look again at page 1");
    expect(container.textContent).not.toContain("The passage names Alpha.");
    await click(button("Alpha"));
    await click(button("Next"));
    expect(container.textContent).toContain("Name the process described in the passage.");
    expect(container.textContent).not.toContain("The passage names Alpha.");
    expect(button("Hint")).toBeTruthy();
  });

  it("accepts a multi-character typed objective answer", async () => {
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([objective]) });
    await click(button("Start quiz"));
    await typeCharacterByCharacter("Mitosis is the process described");
    expect(container.querySelector("textarea")?.value).toBe("Mitosis is the process described");
  });

  it("keeps a past attempt in review when its exam type differs from the active one", async () => {
    await updateDocumentStudy("doc-cross", current => appendQuizAttempt(current, attempt({
      id: "quiz-standard", mode: "quiz", examType: "standard", questions: [objective], answers: ["Mitosis"],
    })));
    await mounting(null, { docId: "doc-cross", persist: true });
    await settle();
    expect(container.textContent).toContain("1 taken");
    await click(button("Review"));
    expect(container.textContent).toContain("Mitosis");
    expect(container.textContent).toContain("1 of 1 marks");
  });

  it("explains and hands off the reviewed attempt, not the active paper", async () => {
    const activePaper = { ...paperFor([mcq]), id: "paper-active", title: "Active paper", mode: "exam" as const, examType: "standard" as const };
    await updateDocumentStudy("doc-review", current => appendQuizAttempt({
      ...current,
      paper: activePaper,
    }, attempt({
      id: "review-exam", mode: "exam", examType: "standard", paperId: "paper-review",
      questions: [essay], answers: ["A long essay"], correct: 0, total: 20,
    })));
    await mounting(null, { docId: "doc-review", persist: true });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await click(button("Review"));
    expect(container.textContent).toContain("Discuss the idea with examples.");

    expect(button("Continue in Ask AI")).toBeFalsy();
    await click(button("Ask AI"));
    await settle();
    expect(container.querySelector(".inline-test-help")).toBeTruthy();
    expect(aiRequests).toHaveLength(1);
    expect(aiRequests[0].messages[0].content).toContain("Discuss the idea with examples.");
    expect(aiRequests[0].messages[0].content).not.toContain("Which term is named in the passage?");
    expect(aiRequests[0].document.text).toContain("Discuss the idea with examples.");

    await click(button("Explain · page 2"));
    expect(container.textContent).toContain("A full answer covers content");
    expect(container.textContent).not.toContain("Alpha is the term used on page 1.");
    expect(container.querySelector(".inline-test-help")).toBeFalsy();
    expect(button("Ask AI")).toBeTruthy();
    await click(button("Ask AI"));
    await settle();
    expect(aiRequests).toHaveLength(2);
    expect(aiRequests[1].messages[0].content).toContain("A full answer covers content");
  });

  it("shows the selected and correct answer text for reviewed examination questions", async () => {
    const activePaper = { ...paperFor([mcq, objective]), id: "paper-active-choices", title: "Active paper", mode: "exam" as const, examType: "standard" as const };
    await updateDocumentStudy("doc-review-choices", current => appendQuizAttempt({
      ...current,
      paper: activePaper,
    }, attempt({
      id: "review-choices", mode: "exam", examType: "standard", paperId: "paper-review-choices",
      questions: [mcq, objective], answers: [1, "Wrong name"], correct: 0, total: 2,
    })));
    await mounting(null, { docId: "doc-review-choices", persist: true });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await click(button("Review"));
    const questions = [...container.querySelectorAll(".study-review-question")];
    expect(questions).toHaveLength(2);
    expect(questions[0].querySelector(".study-review-choices span.correct")?.textContent).toContain("Alpha");
    expect(questions[0].querySelector(".study-review-choices span.wrong")?.textContent).toContain("Beta");
    expect(questions[1].textContent).toContain("Wrong name");
    expect(questions[1].textContent).toContain("Mitosis");
  });

  it("flags low-confidence scored answers for review", async () => {
    const activePaper = { ...paperFor([mcq]), id: "paper-review-flag", title: "Quiz with a review flag" };
    await updateDocumentStudy("doc-review-flag", current => appendQuizAttempt({
      ...current,
      paper: activePaper,
    }, attempt({
      id: "review-flag", mode: "quiz", examType: "basic", paperId: activePaper.id,
      questions: [mcq], answers: [0], correct: 0, total: 1,
      scoreResults: [{
        questionId: mcq.id, rubricId: "theory-short", criterionScores: [],
        total: 0, max: 1, confidence: "low", needsReview: true, note: "Check manually.",
      }],
    })));
    await mounting(null, { docId: "doc-review-flag", persist: true });
    await settle();
    await click(button("Review"));
    const flag = container.querySelector(".study-review-flag");
    expect(flag?.textContent?.trim().toLowerCase()).toBe("needs review");
    expect(flag?.querySelector("svg")).toBeTruthy();
    expect(container.textContent).toContain("0/1 marks");
    expect(container.textContent).toContain("low confidence");
  });

  it("opens an explanation directly below the reviewed question it belongs to", async () => {
    const activePaper = { ...paperFor([mcq, objective]), id: "paper-active-explain", title: "Active paper", mode: "exam" as const, examType: "standard" as const };
    await updateDocumentStudy("doc-review-explain", current => appendQuizAttempt({
      ...current,
      paper: activePaper,
    }, attempt({
      id: "review-explain", mode: "exam", examType: "standard", paperId: "paper-review-explain",
      questions: [mcq, objective], answers: [0, "Mitosis"], correct: 2, total: 2,
    })));
    await mounting(null, { docId: "doc-review-explain", persist: true });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await click(button("Review"));
    await click(button("Explain · page 1"));
    const questions = [...container.querySelectorAll(".study-review-question")];
    const explain = questions[0].querySelector(".study-explain");
    expect(explain).toBeTruthy();
    const lead = explain?.querySelector(".study-answer-lead");
    const text = explain?.querySelector(".study-explain-text");
    expect(lead?.textContent).toBe("The correct answer is A — Alpha.");
    expect(lead && text && (lead.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(text?.textContent).toContain("Explanation:");
    expect(questions[0].textContent).toContain("Alpha is the term used on page 1.");
    expect(questions[0].textContent).not.toContain("Answer:");
    expect(questions[1].querySelector(".study-explain")).toBeNull();
  });

  it("shows short End and Cancel controls and the paper title during a quiz", async () => {
    await mounting({ tab: "quiz", id: 1 }, { docId: "doc-quiz-controls" });
    await click(button("Start quiz"));
    expect(button("End")?.getAttribute("aria-label")).toBe("End");
    expect(button("Cancel")?.getAttribute("aria-label")).toBe("Cancel");
    expect(container.querySelector(".study-test-title")?.textContent).toBe("Practice quiz");
  });

  it("shows short End and Cancel controls and the paper title during an examination", async () => {
    const examPaper = { ...paperFor([mcq]), mode: "exam" as const, examType: "standard" as const };
    await mounting({ tab: "exam", id: 1 }, { docId: "doc-exam-controls", paper: examPaper });
    await settle();
    await click(button("Start examination"));
    expect(button("End")?.getAttribute("aria-label")).toBe("End");
    expect(button("Cancel")?.getAttribute("aria-label")).toBe("Cancel");
    expect(container.querySelector(".study-test-title")?.textContent).toBeTruthy();
  });

  it("offers a drawing canvas and paper-upload option for drawing questions", async () => {
    const drawing: ExamQuestion = {
      id: "question-drawing",
      kind: "drawing",
      section: "practical",
      prompt: "Draw a logic diagram of a 4-bit ring counter using D flip-flops.",
      page: 1,
      source: "The passage describes the ring counter.",
      marks: 20,
      explanation: "A correct diagram shows four D flip-flops connected in a ring.",
      rubricId: "drawing-general",
      imageAnswer: true,
    };
    const examPaper = {
      ...paperFor([drawing]),
      mode: "exam" as const,
      examType: "standard" as const,
      blueprint: { objective: 0, theory: 0, practical: 1 },
      totalMarks: 20,
    };
    await mounting({ tab: "exam", id: 1 }, { paper: examPaper });
    await settle();
    await click(button("Start examination"));
    expect(container.querySelector('canvas[aria-label="Drawing answer canvas"]')).toBeTruthy();
    expect(container.querySelector('input[aria-label="Upload drawing image"]')).toBeTruthy();
    expect(button("Clear drawing")).toBeTruthy();
  });

  it("End scores and records the attempt, shows its achievement, and opens review only on request", async () => {
    await mounting({ tab: "quiz", id: 1 }, { docId: "doc-end-control", persist: true });
    await settle();
    await click(button("Start quiz"));
    await click(button("Alpha"));
    await click(button("End"));
    await settle();
    const card = container.querySelector(".test-achievement");
    expect(card?.getAttribute("data-tier")).toBe("platinum");
    expect(card?.querySelector(".ach-grade")?.textContent).toBe("A+");
    expect(card?.querySelector(".ach-classification")?.textContent).toBe("Distinction");
    expect(card?.querySelector(".ach-marks strong")?.textContent).toBe("1/1");
    expect(card?.querySelector(".ach-marks")?.getAttribute("aria-label")).toBe("1/1 correct");
    expect(card?.textContent).toContain("Quiz accomplishment");
    expect(button("Retake")).toBeTruthy();
    expect(container.querySelector(".study-review")).toBeNull();
    const saved = await getDocumentStudy("doc-end-control");
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ correct: 1, total: 1 });
    expect(saved.activeTest).toBeNull();
    const activities = await getStudyActivities();
    expect(activities.filter(activity => activity.docId === "doc-end-control" && activity.kind === "quiz")).toHaveLength(1);
    await click(button("Review answers"));
    expect(container.querySelector(".study-review")).toBeTruthy();
    expect(container.textContent).toContain("1 of 1 marks");
  });

  it("shows a past examination's achievement when its card is selected without opening review", async () => {
    await updateDocumentStudy("doc-achievement-select", current => appendQuizAttempt(current, attempt({
      id: "past-exam",
      mode: "exam",
      examType: "standard",
      questions: [mcq, essay],
      answers: [0, "A developed answer."],
      correct: 8,
      total: 10,
      sectionScores: {
        objective: { correct: 6, total: 8 },
        theory: { correct: 2, total: 2 },
      },
    })));
    await mounting(null, { docId: "doc-achievement-select", persist: true });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    expect(container.querySelector(".test-achievement")).toBeNull();
    expect(container.querySelector(".study-insights")?.textContent).toContain("Performance & insights");
    const select = container.querySelector<HTMLButtonElement>(".study-quiz-history-select");
    expect(select?.getAttribute("aria-pressed")).toBe("false");
    await click(select ?? undefined);
    const card = container.querySelector(".test-achievement");
    expect(card?.getAttribute("data-tier")).toBe("silver");
    expect(card?.querySelector(".ach-grade")?.textContent).toBe("A");
    expect(card?.querySelector(".ach-classification")?.textContent).toBe("Distinction");
    expect(card?.querySelector(".ach-marks strong")?.textContent).toBe("8/10");
    expect(card?.querySelector(".ach-marks")?.getAttribute("aria-label")).toBe("8/10 correct");
    expect(card?.textContent).toContain("Exam accomplishment");
    expect(card?.textContent).toContain("Objective");
    expect(card?.textContent).toContain("Theory");
    expect(container.querySelector(".study-insights")).toBeNull();
    expect(container.querySelector(".study-review")).toBeNull();
    expect(container.querySelector(".study-quiz-history-select")?.getAttribute("aria-pressed")).toBe("true");
    await click(button("Review"));
    expect(container.querySelector(".study-review")).toBeTruthy();
  });

  it("renders exam performance insights until a past attempt is selected", async () => {
    const examPaper = { ...paperFor([mcq]), mode: "exam" as const, examType: "standard" as const };
    await mounting({ tab: "exam", id: 1 }, { docId: "doc-exam-insights", paper: examPaper });
    await settle();
    const panel = container.querySelector(".study-insights");
    expect(panel).toBeTruthy();
    expect(panel?.textContent).toContain("Performance & insights");
    expect(panel?.textContent).toContain("Exam accuracy");
    expect(panel?.textContent).toContain("Entrance");
    expect(panel?.textContent).toContain("Standard");
    expect(panel?.textContent).toContain("Image-scored");
    expect(container.querySelector(".test-achievement")).toBeNull();
  });

  it("renders quiz performance insights when no quiz attempt is selected", async () => {
    const docId = "doc-quiz-insights";
    const now = Date.now() - 1_000;
    await recordStudyActivity({ kind: "quiz", docId, at: now - 1_000, durationMs: 60_000, correct: 8, total: 10 });
    await recordStudyActivity({ kind: "quiz", docId, at: now, durationMs: 60_000, correct: 6, total: 10 });
    await mounting({ tab: "quiz", id: 1 }, { docId, persist: true, paper: paperFor([mcq]) });
    await settle();
    const panel = container.querySelector(".study-insights");
    expect(panel?.textContent).toContain("Performance & insights");
    expect(panel?.textContent).toContain("Quiz accuracy 70%");
    expect(panel?.textContent).toContain("Quizzes taken 2");
    expect(panel?.textContent).toContain("Overall accuracy 70%");
    expect(panel?.textContent).not.toContain("Exam accuracy");
  });

  it("Cancel confirmation abandons the active test without recording history", async () => {
    await mounting({ tab: "quiz", id: 1 }, { docId: "doc-cancel-control", persist: true });
    await settle();
    await click(button("Start quiz"));
    await click(button("Alpha"));
    await click(button("Cancel"));
    expect(document.body.textContent).toContain("Your answers will be discarded and no result will be recorded.");
    await click(dialogButton("Keep working"));
    expect(container.textContent).toContain("Which term is named in the passage?");
    await click(button("Cancel"));
    await click(dialogButton("Yes, Cancel"));
    await settle();
    expect(container.textContent).not.toContain("Which term is named in the passage?");
    expect(button("Start quiz")).toBeTruthy();
    const saved = await getDocumentStudy("doc-cancel-control");
    expect(saved.quizHistory).toHaveLength(0);
    expect(saved.quizAttempts).toBe(0);
    expect(saved.activeTest).toBeNull();
    const activities = await getStudyActivities();
    expect(activities.filter(activity => activity.docId === "doc-cancel-control")).toHaveLength(0);
  });
});

describe("inline test Ask AI", () => {
  const inline = () => container.querySelector(".inline-test-help");
  const followUp = () => inline()?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask a follow-up about this question"]');
  const sendButton = () => inline()?.querySelector<HTMLButtonElement>('button[aria-label="Send follow-up"]');
  const stopButton = () => inline()?.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');
  const openForAnswer = async () => {
    await mounting({ tab: "quiz", id: 1 }, { paper: paperFor([mcq, objective]) });
    await click(button("Start quiz"));
    await click(button("Alpha"));
    await click(button("Ask AI"));
    await settle();
  };

  it("streams an explanation, sends Enter follow-ups with history, and keeps Shift+Enter as text", async () => {
    await openForAnswer();
    expect(aiRequests).toHaveLength(1);
    const firstId = aiRequests[0].id;
    expect(aiRequests[0].messages).toHaveLength(1);
    expect(stopButton()).toBeTruthy();
    expect(container.textContent).toContain("Thinking");
    await emitAi("another-request", "delta", { text: "Wrong stream." });
    await emitAi("another-request", "done");
    expect(inline()?.textContent).not.toContain("Wrong stream.");
    expect(stopButton()).toBeTruthy();
    await emitAi(firstId, "delta", { text: "Alpha is correct because " });
    await emitAi(firstId, "delta", { text: "the passage names it." });
    expect(inline()?.textContent).toContain("Alpha is correct because the passage names it.");
    await emitAi(firstId, "done");
    expect(stopButton()).toBeNull();
    expect(sendButton()?.disabled).toBe(true);

    await typeInto(followUp()!, "Why not Beta?");
    await act(async () => { followUp()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })); });
    expect(aiRequests).toHaveLength(1);
    await act(async () => { followUp()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await settle();
    expect(aiRequests).toHaveLength(2);
    expect(aiRequests[1].messages).toHaveLength(3);
    expect(aiRequests[1].messages[0]).toMatchObject({ role: "user", content: aiRequests[0].messages[0].content });
    expect(aiRequests[1].messages[1]).toMatchObject({ role: "assistant", content: "Alpha is correct because the passage names it." });
    expect(aiRequests[1].messages[2]).toMatchObject({ role: "user", content: "Why not Beta?" });
    await emitAi(aiRequests[1].id, "delta", { text: "Beta is wrong." });
    await emitAi(aiRequests[1].id, "done");
    expect(inline()?.textContent).toContain("Beta is wrong.");
  });

  it("keeps the grounding prompt out of the chat while preserving it for follow-ups", async () => {
    await openForAnswer();
    expect(aiRequests[0].messages[0].content).toContain("Test context:");
    expect(inline()?.textContent).not.toContain("Test context:");
    expect(inline()?.textContent).not.toContain("Help the learner understand this test question");
    expect(inline()?.textContent).not.toContain("Rubric criteria:");
    expect(inline()?.querySelectorAll(".inline-test-help-turn.user")).toHaveLength(0);
    await emitAi(aiRequests[0].id, "delta", { text: "Let's unpack it together." });
    await emitAi(aiRequests[0].id, "done");
    expect(inline()?.textContent).toContain("Let's unpack it together.");
    await typeInto(followUp()!, "Why not Beta?");
    await click(sendButton()!);
    await settle();
    const userTurns = inline()?.querySelectorAll(".inline-test-help-turn.user") ?? [];
    expect(userTurns).toHaveLength(1);
    expect(userTurns[0].textContent).toContain("Why not Beta?");
    expect(aiRequests[1].messages[0]).toMatchObject({ role: "user", content: aiRequests[0].messages[0].content });
  });

  it("stops the active request and retries a failed answer with the same history", async () => {
    await openForAnswer();
    const firstId = aiRequests[0].id;
    await emitAi(firstId, "error", { message: "The model stopped working." });
    expect(inline()?.textContent).toContain("The model stopped working.");
    expect(stopButton()).toBeNull();
    expect(button("Retry")).toBeTruthy();
    await click(button("Retry"));
    await settle();
    expect(aiRequests).toHaveLength(2);
    expect(aiRequests[1].messages).toEqual(aiRequests[0].messages);
    expect(inline()?.textContent).not.toContain("The model stopped working.");
    await emitAi(aiRequests[1].id, "delta", { text: "Try again." });
    await emitAi(aiRequests[1].id, "done");
    expect(inline()?.textContent).toContain("Try again.");

    await typeInto(followUp()!, "One more question");
    await click(sendButton()!);
    await settle();
    const thirdId = aiRequests[2].id;
    expect(stopButton()).toBeTruthy();
    await click(stopButton()!);
    expect(aiCancelled).toContain(thirdId);
    expect(stopButton()).toBeNull();
    expect(inline()?.textContent).toContain("Stopped.");
  });

  it("closes with X or Escape, cancels streaming, and clears when moving to the next question", async () => {
    await openForAnswer();
    const firstId = aiRequests[0].id;
    await click(inline()?.querySelector('button[aria-label="Close Ask AI"]') ?? undefined);
    expect(aiCancelled).toContain(firstId);
    expect(inline()).toBeFalsy();
    expect(container.textContent).toContain("Which term is named in the passage?");

    await click(button("Ask AI"));
    await settle();
    const secondId = aiRequests[1].id;
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(aiCancelled).toContain(secondId);
    expect(inline()).toBeFalsy();

    await click(button("Ask AI"));
    await settle();
    const thirdId = aiRequests[2].id;
    await click(button("Next"));
    await settle();
    expect(aiCancelled).toContain(thirdId);
    expect(inline()).toBeFalsy();
    expect(container.textContent).toContain("Name the process described in the passage.");
  });
});

describe("incremental exam scoring", () => {
  const examPaperFor = (questions: ExamQuestion[]): ExamPaper => ({
    ...paperFor(questions),
    id: "paper-exam",
    mode: "exam",
    examType: "standard",
    title: "Practice examination",
    blueprint: questions.reduce<Record<string, number>>((counts, question) => ({
      ...counts,
      [question.section]: (counts[question.section] ?? 0) + 1,
    }), {}),
    totalMarks: questions.reduce((sum, question) => sum + question.marks, 0),
  });
  const scoreFor = (question: ExamQuestion, total: number, overrides: Partial<ScoreResult> = {}): ScoreResult => ({
    questionId: question.id,
    rubricId: question.rubricId ?? (question.kind === "essay" ? "coem" : question.kind === "theory" ? "theory-short" : "drawing-general"),
    criterionScores: [],
    total,
    max: question.marks,
    confidence: "high",
    needsReview: false,
    note: "",
    ...overrides,
  });
  const deferred = <T,>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  const startExam = async (paper: ExamPaper, options: Parameters<typeof mounting>[1] = {}) => {
    await mounting({ tab: "exam", id: 1, examType: "standard" }, { ...options, paper });
    await settle();
    await click(button("Start examination"));
  };
  const routes: ScoreRoute[] = [{
    id: "route-selected", label: "Gemini Vision", mode: "online", provider: "gemini",
    model: "gemini-vision", imageSupport: "yes", selected: true,
  }];
  const diagramResult = (model = "Gemini Vision", svg = validDiagramSvg): ReferenceDiagramOutcome => ({
    ok: true,
    diagram: { status: "ready", svg, model, createdAt: 100 },
  });
  const seedReviewedAttempt = async (docId: string, value: TestAttempt) => {
    const questions = value.questions.filter((question): question is ExamQuestion => "kind" in question);
    await updateDocumentStudy(docId, current => appendQuizAttempt({
      ...current,
      paper: examPaperFor(questions),
    }, value));
  };
  const openHistoryReview = async (docId: string, options: Parameters<typeof mounting>[1] = {}) => {
    await mounting(null, { docId, persist: true, ...options });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(button("Review"));
    await settle();
  };
  const reviewCards = () => [...container.querySelectorAll(".study-review-question")] as HTMLElement[];
  const cardButton = (card: HTMLElement, text: string) => [...card.querySelectorAll("button")]
    .find(node => node.textContent?.includes(text));
  const completedDrawingAttempt = (question: ExamQuestion, overrides: Partial<TestAttempt> = {}) => attempt({
    id: "attempt-drawing",
    mode: "exam",
    examType: "standard",
    paperId: "paper-exam",
    questions: [question],
    answers: [{ dataUrl: "data:image/png;base64,learner", text: "" }],
    correct: 10,
    total: question.marks,
    scoreResults: [scoreFor(question, 10)],
    ...overrides,
  });

  it("marks an answered written question in the background when Next is pressed without delaying the next question", async () => {
    const first = { ...essay, id: "bg-first", prompt: "Explain osmosis." };
    const second = { ...essay, id: "bg-second", prompt: "Explain diffusion." };
    const pending = deferred<TestScoreOutcome>();
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn((request: TestScoreRequest) => {
      requests.push(request);
      return pending.promise;
    });
    await startExam(examPaperFor([first, second]), { onScoreItem });
    await typeInto(container.querySelector("textarea")!, "Water crosses the membrane.");
    await click(button("Next"));
    expect(container.textContent).toContain("Explain diffusion.");
    expect(container.textContent).toContain("Marking your answer...");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      question: expect.objectContaining({ id: "bg-first" }),
      answer: "Water crosses the membrane.",
    });
    expect(requests[0].image).toBeUndefined();
    await act(async () => { pending.resolve({ ok: true, score: scoreFor(requests[0].question, 8) }); });
    await settle();
    expect(container.textContent).not.toContain("Marking your answer...");
    expect(container.querySelector(".test-achievement")).toBeNull();
  });

  it("shows provisional completion immediately and finalizes once for valid zero and needsReview marks", async () => {
    const first = { ...essay, id: "finish-first", prompt: "First written answer." };
    const second = { ...essay, id: "finish-second", prompt: "Second written answer." };
    const requests: TestScoreRequest[] = [];
    const pending = new Map<string, ReturnType<typeof deferred<TestScoreOutcome>>[]>();
    const onScoreItem = vi.fn((request: TestScoreRequest) => {
      requests.push(request);
      const outcome = deferred<TestScoreOutcome>();
      pending.set(request.question.id, [...(pending.get(request.question.id) ?? []), outcome]);
      return outcome.promise;
    });
    await startExam(examPaperFor([first, second]), {
      docId: "doc-incremental-finish", persist: true, onScoreItem,
    });
    await typeInto(container.querySelector("textarea")!, "First response.");
    await click(button("Next"));
    await typeInto(container.querySelector("textarea")!, "Second response.");
    await click(button("Finish examination"));
    await settle();
    const provisional = container.querySelector(".test-achievement");
    expect(provisional?.classList.contains("test-achievement-pending")).toBe(true);
    expect(provisional?.getAttribute("data-tier")).toBeNull();
    expect(provisional?.textContent).toContain("Test submitted");
    expect(provisional?.textContent).toContain("0 of 100 marks assessed");
    expect(provisional?.textContent).toContain("2 still marking");
    expect(provisional?.textContent).not.toContain("Congratulations");
    expect(provisional?.querySelector(".ach-rosette")).toBeNull();
    expect(container.textContent).toContain("Past examinations");
    expect(container.textContent).toContain("1 marking");
    expect(button("Cancel")).toBeUndefined();
    expect(button("End")).toBeUndefined();
    expect(requests).toHaveLength(2);
    expect(requests[0].signal?.aborted).toBe(true);
    expect(requests[1]).toMatchObject({
      question: expect.objectContaining({ id: first.id }),
      answer: "First response.",
    });
    const pendingState = await getDocumentStudy("doc-incremental-finish");
    expect(pendingState.activeTest).toBeNull();
    expect(pendingState.quizAttempts).toBe(0);
    expect(pendingState.quizHistory).toHaveLength(1);
    const pendingAttempt = pendingState.quizHistory[0];
    expect(pendingAttempt.marking?.pending).toHaveLength(2);
    expect(pendingAttempt.scoreResults).toHaveLength(0);
    const firstMark = pendingAttempt.marking?.pending.find(mark => mark.questionId === first.id);
    expect(firstMark).toMatchObject({ automaticRequests: 2, next: "auto" });
    expect(firstMark?.lastError).toBeUndefined();
    expect(pendingAttempt.marking?.pending.find(mark => mark.questionId === second.id)).toMatchObject({
      automaticRequests: 0, next: "auto",
    });
    expect((await getStudyActivities()).filter(activity => activity.docId === "doc-incremental-finish")).toHaveLength(0);
    await act(async () => { pending.get(first.id)![0].resolve({ ok: true, score: scoreFor(requests[0].question, 19) }); });
    await settle();
    expect(container.querySelector(".test-achievement-pending")).toBeTruthy();
    await act(async () => { pending.get(first.id)![1].resolve({ ok: true, score: scoreFor(requests[1].question, 0) }); });
    await settle();
    expect(requests).toHaveLength(3);
    expect(requests[2].question.id).toBe(second.id);
    expect(container.querySelector(".test-achievement-pending")?.textContent).toContain("0 of 100 marks assessed");
    await act(async () => {
      pending.get(second.id)![0].resolve({
        ok: true,
        score: scoreFor(requests[2].question, 7, { confidence: "low", needsReview: true }),
      });
    });
    await settle();
    const card = container.querySelector(".test-achievement");
    expect(card?.classList.contains("test-achievement-pending")).toBe(false);
    expect(card?.getAttribute("data-tier")).toBeTruthy();
    expect(card?.textContent).toContain("7/100");
    const saved = await getDocumentStudy("doc-incremental-finish");
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 7, total: 100 });
    expect(saved.quizAttempts).toBe(1);
    expect(saved.quizHistory[0].scoreResults).toHaveLength(2);
    expect(saved.quizHistory[0].scoreResults[0]).toMatchObject({ total: 0, needsReview: false });
    expect(saved.quizHistory[0].scoreResults[1]).toMatchObject({ total: 7, needsReview: true });
    expect(saved.activeTest).toBeNull();
    const activities = await getStudyActivities();
    expect(activities.filter(activity => activity.docId === "doc-incremental-finish" && activity.kind === "exam")).toHaveLength(1);
  });

  it("keeps failed marks pending without a global failure and retries one question after review", async () => {
    const first = { ...essay, id: "fail-first", prompt: "First written answer." };
    const second = { ...essay, id: "fail-second", prompt: "Second written answer." };
    const requests: TestScoreRequest[] = [];
    const q2Pending = deferred<TestScoreOutcome>();
    let firstCalls = 0;
    let secondCalls = 0;
    const onScoreItem = vi.fn((request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      if (request.question.id === first.id) {
        firstCalls += 1;
        if (firstCalls === 1) return Promise.resolve({ ok: false, error: "The key was rejected.", code: "auth" });
        return Promise.resolve({ ok: true, score: scoreFor(request.question, 9) });
      }
      secondCalls += 1;
      if (secondCalls === 1) return q2Pending.promise;
      return Promise.resolve({ ok: true, score: scoreFor(request.question, 6) });
    });
    await startExam(examPaperFor([first, second]), {
      docId: "doc-incremental-failure", persist: true, onScoreItem,
    });
    await typeInto(container.querySelector("textarea")!, "First answer snapshot.");
    await click(button("Next"));
    await settle();
    expect(container.textContent).toContain("Couldn't mark question 1");
    await typeInto(container.querySelector("textarea")!, "Second answer snapshot.");
    await click(button("Finish examination"));
    await settle();
    const provisional = container.querySelector(".test-achievement-pending");
    expect(provisional?.textContent).toContain("0 of 100 marks assessed");
    expect(provisional?.textContent).toContain("2 still marking");
    expect(provisional?.textContent).not.toContain("Couldn't mark");
    expect(container.querySelector(".study-review")?.textContent ?? "").not.toContain("Retry marking");
    expect(button("Cancel")).toBeUndefined();
    expect(button("End")).toBeUndefined();
    expect(requests).toHaveLength(2);
    const beforeRetry = await getDocumentStudy("doc-incremental-failure");
    expect(beforeRetry.activeTest).toBeNull();
    expect(beforeRetry.quizAttempts).toBe(0);
    expect(beforeRetry.quizHistory).toHaveLength(1);
    const pendingAttempt = beforeRetry.quizHistory[0];
    expect(pendingAttempt.marking?.pending.find(mark => mark.questionId === first.id)).toMatchObject({
      automaticRequests: 1, next: "manual", lastError: { message: "The key was rejected.", code: "auth" },
    });
    expect(pendingAttempt.marking?.pending.find(mark => mark.questionId === first.id)?.rejectedRoutes).toBeUndefined();
    expect(pendingAttempt.marking?.pending.find(mark => mark.questionId === second.id)).toMatchObject({
      automaticRequests: 1, next: "auto",
    });
    expect((await getStudyActivities()).filter(activity => activity.docId === "doc-incremental-failure")).toHaveLength(0);
    await act(async () => { q2Pending.resolve({ ok: false, error: "The key was rejected.", code: "auth" }); });
    await settle();
    expect(container.querySelector(".test-achievement-pending")?.textContent).toContain("2 still marking");
    expect(button("Retry marking")).toBeUndefined();
    expect(requests).toHaveLength(2);
    await click(button("Review answers"));
    await settle();
    expect(container.querySelector(".study-review")?.textContent).toContain("0 of 100 marks assessed · 2 still marking");
    const failedRows = [...container.querySelectorAll(".study-review-marking.failed")];
    expect(failedRows).toHaveLength(2);
    expect(failedRows[0].textContent).toContain("The key was rejected.");
    expect(failedRows[0].textContent).toContain("Retry marking");
    const retryFirst = failedRows[0].querySelector("button") as HTMLButtonElement;
    await click(retryFirst);
    await settle();
    expect(requests).toHaveLength(3);
    expect(requests[2]).toMatchObject({
      question: expect.objectContaining({ id: first.id }),
      answer: "First answer snapshot.",
    });
    expect(requests[2].route).toMatchObject({ id: "default" });
    expect(container.querySelector(".study-review")?.textContent).toContain("9 of 100 marks assessed · 1 still marking");
    const partial = await getDocumentStudy("doc-incremental-failure");
    expect(partial.quizHistory).toHaveLength(1);
    expect(partial.quizHistory[0].correct).toBe(9);
    expect(partial.quizHistory[0].scoreResults).toEqual([
      expect.objectContaining({ questionId: first.id, total: 9 }),
    ]);
    expect(partial.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({ questionId: second.id, next: "manual" }),
    ]);
    expect(partial.quizAttempts).toBe(0);
    expect((await getStudyActivities()).filter(activity => activity.docId === "doc-incremental-failure")).toHaveLength(0);
    const retrySecond = button("Retry marking") as HTMLButtonElement;
    await act(async () => {
      retrySecond.click();
      retrySecond.click();
    });
    await settle();
    expect(requests).toHaveLength(4);
    expect(requests[3]).toMatchObject({
      question: expect.objectContaining({ id: second.id }),
      answer: "Second answer snapshot.",
    });
    expect(container.querySelector(".study-review")?.textContent).toContain("15 of 100 marks");
    expect(container.querySelector(".study-review")?.textContent).not.toContain("Retry marking");
    const saved = await getDocumentStudy("doc-incremental-failure");
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 15, total: 100 });
    expect(saved.quizAttempts).toBe(1);
    expect(saved.activeTest).toBeNull();
    expect((await getStudyActivities()).filter(activity => activity.docId === "doc-incremental-failure")).toHaveLength(1);
  });

  it("scores an unanswered written question as zero without calling the model", async () => {
    const first = { ...essay, id: "unanswered-first", prompt: "First written answer." };
    const second = { ...essay, id: "unanswered-second", prompt: "Second written answer." };
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => ({
      ok: true, score: scoreFor(request.question, 8),
    }));
    await startExam(examPaperFor([first, second]), {
      docId: "doc-incremental-unanswered", persist: true, onScoreItem,
    });
    await typeInto(container.querySelector("textarea")!, "Only the first is answered.");
    await click(button("Next"));
    await settle();
    expect(container.querySelector("textarea")?.value).toBe("");
    await click(button("End"));
    await settle();
    expect(onScoreItem).toHaveBeenCalledTimes(1);
    expect(onScoreItem.mock.calls[0][0].question.id).toBe("unanswered-first");
    const saved = await getDocumentStudy("doc-incremental-unanswered");
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ correct: 8, total: 100 });
    expect(saved.quizHistory[0].answers).toEqual(["Only the first is answered.", null]);
    expect(saved.quizHistory[0].scoreResults).toHaveLength(1);
  });

  it("retries a failed background job when the test is finished", async () => {
    const first = { ...essay, id: "background-fail", prompt: "First written answer." };
    const second = { ...essay, id: "background-ok", prompt: "Second written answer." };
    const firstAttempts = vi.fn();
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      if (request.question.id === first.id) {
        firstAttempts();
        if (firstAttempts.mock.calls.length === 1) return { ok: false, error: "Temporary model failure." };
      }
      return { ok: true, score: scoreFor(request.question, 6) };
    });
    await startExam(examPaperFor([first, second]), {
      docId: "doc-incremental-background-failure", persist: true, onScoreItem,
    });
    await typeInto(container.querySelector("textarea")!, "First response.");
    await click(button("Next"));
    await settle();
    expect(container.textContent).toContain("Second written answer.");
    await typeInto(container.querySelector("textarea")!, "Second response.");
    await click(button("Finish examination"));
    await settle();
    expect(firstAttempts).toHaveBeenCalledTimes(2);
    expect(onScoreItem).toHaveBeenCalledTimes(3);
    expect(container.querySelector(".test-achievement")?.textContent).toContain("12/100");
    const saved = await getDocumentStudy("doc-incremental-background-failure");
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ correct: 12, total: 100 });
    expect(saved.activeTest).toBeNull();
  });

  it("cancels background scoring when leaving an unfinished test and keeps the active test", async () => {
    const first = { ...essay, id: "leave-first", prompt: "First saved answer." };
    const second = { ...essay, id: "leave-second", prompt: "Second saved answer." };
    const pending = deferred<TestScoreOutcome>();
    let signal: AbortSignal | undefined;
    const onScoreItem = vi.fn((request: TestScoreRequest) => {
      signal = request.signal;
      return pending.promise;
    });
    const docId = "doc-incremental-leaving";
    await startExam(examPaperFor([first, second]), { docId, persist: true, onScoreItem });
    await typeInto(container.querySelector("textarea")!, "Saved answer.");
    await click(button("Next"));
    await settle();
    expect(signal?.aborted).toBe(false);
    await mounting(null, { docId, persist: true, tab: "summary", onScoreItem });
    await settle();
    expect(signal?.aborted).toBe(true);
    const frozen = await getDocumentStudy(docId);
    expect(frozen.activeTest?.answers).toMatchObject(["Saved answer."]);
    expect(frozen.activeTest?.questionIndex).toBe(1);
    expect(frozen.activeTest?.timer.endAt).not.toBeNull();
    expect(frozen.quizHistory).toHaveLength(0);
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem });
    await settle();
    expect(container.textContent).toContain("Second saved answer.");
    expect(container.querySelector("textarea")?.value).toBe("");
  });

  it("aborts and counts an in-flight request at Finish, saves pending marks, and resumes them on reopen", async () => {
    const first = { ...essay, id: "reopen-first", prompt: "First reopen answer." };
    const second = { ...essay, id: "reopen-second", prompt: "Second reopen answer." };
    const requests: TestScoreRequest[] = [];
    const firstPending = deferred<TestScoreOutcome>();
    const secondPending = deferred<TestScoreOutcome>();
    const onScoreItem = vi.fn((request: TestScoreRequest) => {
      requests.push(request);
      return request.question.id === first.id ? firstPending.promise : secondPending.promise;
    });
    const docId = "doc-incremental-reopen";
    await startExam(examPaperFor([first, second]), { docId, persist: true, onScoreItem });
    await typeInto(container.querySelector("textarea")!, "First reopen snapshot.");
    await click(button("Next"));
    await settle();
    await typeInto(container.querySelector("textarea")!, "Second reopen snapshot.");
    await click(button("Finish examination"));
    await settle();
    expect(container.querySelector(".test-achievement-pending")).toBeTruthy();
    expect(requests).toHaveLength(2);
    expect(requests[0].signal?.aborted).toBe(true);
    expect(requests[1].signal?.aborted).toBe(false);
    const pendingState = await getDocumentStudy(docId);
    expect(pendingState.activeTest).toBeNull();
    expect(pendingState.quizAttempts).toBe(0);
    expect(pendingState.quizHistory).toHaveLength(1);
    expect(pendingState.quizHistory[0].marking?.pending).toHaveLength(2);
    const firstMark = pendingState.quizHistory[0].marking?.pending.find(mark => mark.questionId === first.id);
    expect(firstMark).toMatchObject({ automaticRequests: 2, next: "auto" });
    expect(firstMark?.lastError).toBeUndefined();
    expect(pendingState.quizHistory[0].marking?.pending.find(mark => mark.questionId === second.id)).toMatchObject({
      automaticRequests: 0, next: "auto",
    });
    expect((await getStudyActivities()).filter(activity => activity.docId === docId)).toHaveLength(0);
    await mounting(null, { docId, persist: true, tab: "summary", onScoreItem });
    await settle();
    expect(requests[1].signal?.aborted).toBe(true);
    const afterLeave = await getDocumentStudy(docId);
    expect(afterLeave.quizHistory).toHaveLength(1);
    expect(afterLeave.quizHistory[0].marking?.pending).toHaveLength(2);
    const reopenedRequests: TestScoreRequest[] = [];
    const onScoreAgain = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      reopenedRequests.push(request);
      return { ok: true, score: scoreFor(request.question, request.question.id === first.id ? 10 : 9) };
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem: onScoreAgain });
    await settle();
    expect(reopenedRequests).toHaveLength(0);
    const historyRow = container.querySelector(".study-quiz-history-select") as HTMLButtonElement;
    expect(historyRow?.textContent).toContain("Marking");
    expect(historyRow?.textContent).toContain("2 still marking");
    await click(historyRow);
    await settle();
    await settle();
    await settle();
    expect(reopenedRequests.map(request => request.question.id)).toEqual([first.id, second.id]);
    const card = container.querySelector(".test-achievement");
    expect(card?.classList.contains("test-achievement-pending")).toBe(false);
    expect(card?.textContent).toContain("19/100");
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 19, total: 100 });
    expect(saved.quizAttempts).toBe(1);
    expect(saved.activeTest).toBeNull();
    expect((await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam")).toHaveLength(1);
  });

  it("falls back to another resolved route when the first route is temporarily unavailable", async () => {
    const question = { ...essay, id: "route-fallback", prompt: "Explain the fallback route." };
    const routes: ScoreRoute[] = [
      { id: "cloud-a", mode: "online", provider: "gemini", model: "a", imageSupport: "yes" },
      { id: "openrouter-b", mode: "online", provider: "openrouter", model: "b", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      if (request.route?.id === "cloud-a") {
        return { ok: false, error: "The service is busy.", code: "transient" };
      }
      return { ok: true, score: scoreFor(request.question, 8) };
    });
    const docId = "doc-incremental-route-fallback";
    await startExam(examPaperFor([question]), {
      docId, persist: true, onScoreItem, resolveScoreRoutes: () => routes,
    });
    await typeInto(container.querySelector("textarea")!, "Answer with fallback.");
    await click(button("Finish examination"));
    await settle();
    await settle();
    await settle();
    expect(requests.map(request => request.route?.id)).toEqual(["cloud-a", "openrouter-b"]);
    expect(requests.map(request => request.answer)).toEqual(["Answer with fallback.", "Answer with fallback."]);
    expect(container.querySelector(".test-achievement")?.textContent).toContain("8/50");
    expect(container.querySelector(".test-achievement-pending")).toBeNull();
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 8, total: 50, scoreResults: [expect.objectContaining({ total: 8 })] });
    expect(saved.quizAttempts).toBe(1);
    expect((await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam")).toHaveLength(1);
  });

  it("repairs an unreadable mark on the same route once and counts the repair", async () => {
    const question = { ...essay, id: "repair-unreadable", prompt: "Explain the repair." };
    const routes: ScoreRoute[] = [
      { id: "only-route", mode: "online", provider: "gemini", model: "a", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      if (requests.length === 1) {
        return {
          ok: false, error: "The model's mark could not be read. Try again.", code: "unreadable",
          repairDetail: "The score response did not contain a JSON object.",
        };
      }
      return { ok: true, score: scoreFor(request.question, 9) };
    });
    const docId = "doc-incremental-repair";
    await startExam(examPaperFor([question]), {
      docId, persist: true, onScoreItem, resolveScoreRoutes: () => routes,
    });
    await typeInto(container.querySelector("textarea")!, "Repair this answer.");
    await click(button("Finish examination"));
    await settle();
    await settle();
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[0].repair).toBeUndefined();
    expect(requests[1].route?.id).toBe("only-route");
    expect(requests[1].repair).toEqual({ detail: "The score response did not contain a JSON object." });
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 9, total: 50 });
    expect(saved.quizAttempts).toBe(1);
  });

  it("tries capable alternatives before repairing the last route with its parse detail", async () => {
    const question = { ...essay, id: "repair-alternatives", prompt: "Explain fallback before repair." };
    const routes: ScoreRoute[] = [
      { id: "route-a", mode: "online", provider: "gemini", model: "a", imageSupport: "yes" },
      { id: "route-b", mode: "online", provider: "openrouter", model: "b", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      if (requests.length === 1) {
        return {
          ok: false, error: "The model's mark could not be read. Try again.", code: "unreadable",
          repairDetail: "The first route returned plain text.",
        };
      }
      if (requests.length === 2) {
        return {
          ok: false, error: "The model's mark could not be read. Try again.", code: "unreadable",
          repairDetail: "The second route omitted the total.",
        };
      }
      return { ok: true, score: scoreFor(request.question, 8) };
    });
    const docId = "doc-incremental-repair-alternatives";
    await startExam(examPaperFor([question]), {
      docId, persist: true, onScoreItem, resolveScoreRoutes: () => routes,
    });
    await typeInto(container.querySelector("textarea")!, "Try every capable route.");
    await click(button("Finish examination"));
    await settle();
    await settle();
    await settle();
    expect(requests.map(request => request.route?.id)).toEqual(["route-a", "route-b", "route-b"]);
    expect(requests[0].repair).toBeUndefined();
    expect(requests[1].repair).toBeUndefined();
    expect(requests[2].repair).toEqual({ detail: "The second route omitted the total." });
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 8, total: 50 });
    expect(saved.quizAttempts).toBe(1);
  });

  it("stops after an unreadable repaired mark and waits for a manual retry", async () => {
    const question = { ...essay, id: "repair-exhausted", prompt: "Explain the failed repair." };
    const routes: ScoreRoute[] = [
      { id: "only-route", mode: "online", provider: "gemini", model: "a", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      if (requests.length === 1) {
        return {
          ok: false, error: "The model's mark could not be read. Try again.", code: "unreadable",
          repairDetail: "The first response was empty.",
        };
      }
      if (requests.length === 2) {
        return {
          ok: false, error: "The model's mark could not be read. Try again.", code: "unreadable",
          repairDetail: "The repaired response still omitted marks.",
        };
      }
      return { ok: true, score: scoreFor(request.question, 7) };
    });
    const docId = "doc-incremental-repair-exhausted";
    await startExam(examPaperFor([question]), {
      docId, persist: true, onScoreItem, resolveScoreRoutes: () => routes,
    });
    await typeInto(container.querySelector("textarea")!, "Repair only once.");
    await click(button("Finish examination"));
    for (let turn = 0; turn < 5; turn += 1) await settle();
    expect(requests).toHaveLength(2);
    expect(requests[1].route?.id).toBe("only-route");
    expect(requests[1].repair).toEqual({ detail: "The first response was empty." });
    const failed = await getDocumentStudy(docId);
    expect(failed.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({
        questionId: question.id, automaticRequests: 2, next: "manual",
        lastError: expect.objectContaining({ code: "unreadable" }),
      }),
    ]);
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    expect(requests).toHaveLength(2);
    await click(button("Review answers"));
    await settle();
    await click(button("Retry marking"));
    await settle();
    await settle();
    expect(requests).toHaveLength(3);
    expect(requests[2].route?.id).toBe("only-route");
    expect(requests[2].repair).toBeUndefined();
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 7, total: 50 });
    expect(saved.quizAttempts).toBe(1);
  });

  it("keeps an image rejection when a question is retried manually", async () => {
    const drawing: ExamQuestion = {
      id: "manual-image-rejection", kind: "drawing", section: "practical",
      prompt: "Draw a plant cell.", page: 1, source: "Plant cells have a cell wall.",
      marks: 20, explanation: "A labelled cell shows its parts.", rubricId: "drawing-general", imageAnswer: true,
    };
    const docId = "doc-incremental-image-rejection";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-image-rejection", mode: "exam", examType: "standard", questions: [drawing],
      answers: [{ dataUrl: "data:image/png;base64,learner", text: "Cell drawing." }],
      correct: 0, total: 20,
      marking: { pending: [{ questionId: drawing.id, automaticRequests: 0, next: "auto" }] },
    })));
    const routes: ScoreRoute[] = [
      { id: "no-vision", mode: "online", provider: "chatgpt", model: "gpt", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      return { ok: false, error: "This model cannot read images.", code: "unsupported" };
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    expect(requests.map(request => request.route?.id)).toEqual(["no-vision"]);
    const failed = await getDocumentStudy(docId);
    expect(failed.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({
        questionId: drawing.id, automaticRequests: 1, next: "manual",
        rejectedRoutes: ["no-vision"], lastError: expect.objectContaining({ code: "unsupported" }),
      }),
    ]);
    await click(button("Review answers"));
    await settle();
    await click(button("Retry marking"));
    await settle();
    await settle();
    expect(requests).toHaveLength(1);
    const retried = await getDocumentStudy(docId);
    expect(retried.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({
        questionId: drawing.id, automaticRequests: 0, next: "manual",
        rejectedRoutes: ["no-vision"], lastError: expect.objectContaining({ code: "unsupported" }),
      }),
    ]);
  });

  it("skips a previously rejected image route when automatic marking resumes", async () => {
    const drawing: ExamQuestion = {
      id: "resume-image-rejection", kind: "drawing", section: "practical",
      prompt: "Draw a leaf.", page: 1, source: "Leaves have veins.",
      marks: 20, explanation: "A leaf shows its veins.", rubricId: "drawing-general", imageAnswer: true,
    };
    const docId = "doc-incremental-resume-image-rejection";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-resume-image-rejection", mode: "exam", examType: "standard", questions: [drawing],
      answers: [{ dataUrl: "data:image/png;base64,learner", text: "Leaf drawing." }],
      correct: 0, total: 20,
      marking: { pending: [{
        questionId: drawing.id, automaticRequests: 0, next: "auto", rejectedRoutes: ["no-vision"],
      }] },
    })));
    const routes: ScoreRoute[] = [
      { id: "no-vision", mode: "online", provider: "chatgpt", model: "gpt", imageSupport: "yes" },
      { id: "vision", mode: "online", provider: "gemini", model: "flash", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      return { ok: true, score: scoreFor(request.question, 18) };
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    await settle();
    expect(requests.map(request => request.route?.id)).toEqual(["vision"]);
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 18, total: 20 });
    expect(saved.quizAttempts).toBe(1);
  });

  it("does not send a request when marking progress cannot be saved", async () => {
    const question = { ...essay, id: "budget-save-failure", prompt: "Explain the saved budget." };
    const docId = "doc-incremental-budget-save-failure";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-budget-save-failure", mode: "exam", examType: "standard", questions: [question],
      answers: ["A saved pending answer."], correct: 0, total: 20,
      marking: { pending: [{ questionId: question.id, automaticRequests: 0, next: "auto" }] },
    })));
    const routes: ScoreRoute[] = [
      { id: "default", mode: "online", provider: "gemini", model: "flash", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      return { ok: true, score: scoreFor(request.question, 12) };
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new Error("Storage is full.");
    });
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    put.mockRestore();
    expect(requests).toHaveLength(0);
    const stored = await getDocumentStudy(docId);
    expect(stored.quizHistory[0].marking?.pending[0]).toMatchObject({ automaticRequests: 0, next: "auto" });
    await click(button("Review answers"));
    await settle();
    expect(container.textContent).toContain("Couldn't save your marking progress. Try again.");
    await click(button("Retry marking"));
    await settle();
    await settle();
    expect(requests).toHaveLength(1);
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 12, total: 20 });
    expect(saved.quizAttempts).toBe(1);
  });

  it("does not reset a manually retried question while it is queued", async () => {
    const question = { ...essay, id: "queued-retry-budget", prompt: "Explain the retry budget." };
    const docId = "doc-incremental-queued-retry";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-queued-retry", mode: "exam", examType: "standard", questions: [question],
      answers: ["A queued retry answer."], correct: 0, total: 20,
      marking: { pending: [{
        questionId: question.id, automaticRequests: 3, next: "manual",
        lastError: { message: "The service is busy.", code: "transient" },
      }] },
    })));
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      return { ok: false, error: "The service is busy.", code: "transient" };
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    await click(button("Review answers"));
    await settle();
    const retry = button("Retry marking") as HTMLButtonElement;
    expect(retry).toBeTruthy();
    await act(async () => {
      retry.click();
      retry.click();
    });
    for (let turn = 0; turn < 8; turn += 1) await settle();
    expect(requests).toHaveLength(3);
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({
        questionId: question.id, automaticRequests: 3, next: "manual",
        lastError: expect.objectContaining({ code: "transient" }),
      }),
    ]);
  });

  it("stops automatic marking after three issued requests and waits for a manual retry", async () => {
    const question = { ...essay, id: "budget-cap", prompt: "Explain the marking budget." };
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      if (requests.length <= 3) return { ok: false, error: "The service is busy.", code: "transient" };
      return { ok: true, score: scoreFor(request.question, 10) };
    });
    const docId = "doc-incremental-budget";
    await startExam(examPaperFor([question]), { docId, persist: true, onScoreItem });
    await typeInto(container.querySelector("textarea")!, "Budget answer.");
    await click(button("Finish examination"));
    await settle();
    await settle();
    await settle();
    expect(requests).toHaveLength(3);
    expect(requests.map(request => request.answer)).toEqual(["Budget answer.", "Budget answer.", "Budget answer."]);
    expect(container.querySelector(".test-achievement-pending")?.textContent).toContain("0 of 50 marks assessed");
    const limited = await getDocumentStudy(docId);
    expect(limited.quizHistory).toHaveLength(1);
    expect(limited.quizHistory[0].correct).toBe(0);
    expect(limited.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({
        questionId: question.id, automaticRequests: 3, next: "manual",
        lastError: expect.objectContaining({ code: "transient" }),
      }),
    ]);
    expect(limited.quizAttempts).toBe(0);
    expect((await getStudyActivities()).filter(activity => activity.docId === docId)).toHaveLength(0);
    await click(button("Review answers"));
    await settle();
    expect(requests).toHaveLength(3);
    const retry = button("Retry marking");
    expect(retry).toBeTruthy();
    await click(retry);
    await settle();
    expect(requests).toHaveLength(4);
    expect(container.querySelector(".study-review")?.textContent).toContain("10 of 50 marks");
    expect(container.querySelector(".study-review")?.textContent).not.toContain("Retry marking");
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 10, total: 50 });
    expect(saved.quizAttempts).toBe(1);
    expect((await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam")).toHaveLength(1);
  });

  it("moves a reopened pending mark to manual when its automatic budget is spent", async () => {
    const question = { ...essay, id: "reload-budget-spent", prompt: "Explain the spent budget." };
    const docId = "doc-incremental-reload-budget-spent";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-reload-budget-spent", mode: "exam", examType: "standard", questions: [question],
      answers: ["A reopened answer."], correct: 0, total: 50,
      marking: { pending: [{ questionId: question.id, automaticRequests: 3, next: "auto" }] },
    })));
    const routes: ScoreRoute[] = [
      { id: "default", mode: "online", provider: "gemini", model: "flash", imageSupport: "yes" },
    ];
    const requests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn(async (request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      return { ok: true, score: scoreFor(request.question, 1) };
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    expect(requests).toHaveLength(0);
    const stored = await getDocumentStudy(docId);
    expect(stored.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({ questionId: question.id, automaticRequests: 3, next: "manual" }),
    ]);
    await click(button("Review answers"));
    await settle();
    expect(button("Retry marking")).toBeTruthy();
  });

  it("runs a manual retry ahead of untouched pending questions without interrupting the active request", async () => {
    const first = { ...essay, id: "queue-first", prompt: "First queue answer." };
    const second = { ...essay, id: "queue-second", prompt: "Second queue answer." };
    const third = { ...essay, id: "queue-third", prompt: "Third queue answer." };
    const docId = "doc-incremental-manual-front";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-front-attempt", mode: "exam", examType: "standard", questions: [first, second, third],
      answers: ["First queue snapshot.", "Second queue snapshot.", "Third queue snapshot."],
      correct: 0, total: 150,
      marking: {
        pending: [
          { questionId: first.id, automaticRequests: 0, next: "auto" },
          {
            questionId: second.id, automaticRequests: 1, next: "manual",
            lastError: { message: "Sign in again.", code: "auth" },
          },
          { questionId: third.id, automaticRequests: 0, next: "auto" },
        ],
      },
    })));
    const requests: TestScoreRequest[] = [];
    const firstCall = deferred<TestScoreOutcome>();
    const secondCall = deferred<TestScoreOutcome>();
    const onScoreItem = vi.fn((request: TestScoreRequest): Promise<TestScoreOutcome> => {
      requests.push(request);
      if (request.question.id === first.id) return firstCall.promise;
      if (request.question.id === second.id) return secondCall.promise;
      return Promise.resolve({ ok: true, score: scoreFor(request.question, 7) });
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    expect(container.querySelector(".study-quiz-history-select")?.textContent).toContain("3 still marking");
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    expect(requests.map(request => request.question.id)).toEqual([first.id]);
    const activeSignal = requests[0].signal;
    expect(activeSignal?.aborted).toBe(false);
    await click(button("Review answers"));
    await settle();
    expect(activeSignal?.aborted).toBe(false);
    const retrySecond = button("Retry marking") as HTMLButtonElement;
    expect(retrySecond).toBeTruthy();
    await click(retrySecond);
    await settle();
    expect(requests.map(request => request.question.id)).toEqual([first.id]);
    await act(async () => { firstCall.resolve({ ok: true, score: scoreFor(first, 10) }); });
    await settle();
    expect(activeSignal?.aborted).toBe(false);
    expect(requests.map(request => request.question.id)).toEqual([first.id, second.id]);
    expect(container.querySelector(".study-review")?.textContent).toContain("10 of 60 marks assessed · 2 still marking");
    await act(async () => { secondCall.resolve({ ok: true, score: scoreFor(second, 8) }); });
    await settle();
    expect(requests.map(request => request.question.id)).toEqual([first.id, second.id, third.id]);
    expect(requests[1].signal?.aborted).toBe(false);
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 25, total: 60 });
    expect(saved.quizHistory[0].scoreResults.map(result => result.questionId).sort()).toEqual([first.id, second.id, third.id].sort());
    expect(saved.quizAttempts).toBe(1);
    expect((await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam")).toHaveLength(1);
  });

  it("does not keep a previous route error on an interrupted request after reopening", async () => {
    const question = { ...essay, id: "reopen-route-error", prompt: "Explain the previous route error." };
    const routes: ScoreRoute[] = [
      { id: "route-a", mode: "online", provider: "gemini", model: "a", imageSupport: "yes" },
      { id: "route-b", mode: "online", provider: "openrouter", model: "b", imageSupport: "yes" },
    ];
    const docId = "doc-incremental-reopen-route-error";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-reopen-route-error", mode: "exam", examType: "standard", questions: [question],
      answers: ["Saved route snapshot."], correct: 0, total: 50,
      marking: {
        pending: [{
          questionId: question.id, automaticRequests: 1, next: "auto",
          lastError: { message: "Sign in again.", code: "auth" },
        }],
      },
    })));
    const requests: TestScoreRequest[] = [];
    const firstRequest = deferred<TestScoreOutcome>();
    const secondRequest = deferred<TestScoreOutcome>();
    const onScoreItem = vi.fn((request: TestScoreRequest) => {
      requests.push(request);
      return requests.length === 1 ? firstRequest.promise : secondRequest.promise;
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    expect(requests.map(request => request.route?.id)).toEqual(["route-b"]);
    const inFlight = await getDocumentStudy(docId);
    expect(inFlight.quizHistory[0].marking?.pending).toEqual([
      expect.objectContaining({ questionId: question.id, automaticRequests: 2, next: "auto" }),
    ]);
    expect(inFlight.quizHistory[0].marking?.pending[0].lastError).toBeUndefined();
    await mounting(null, { docId, persist: true, tab: "summary", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    expect(requests[0].signal?.aborted).toBe(true);
    await act(async () => { firstRequest.resolve({ ok: true, score: scoreFor(question, 1) }); });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem, resolveScoreRoutes: () => routes });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    expect(requests.map(request => request.route?.id)).toEqual(["route-b", "route-b"]);
    await act(async () => { secondRequest.resolve({ ok: true, score: scoreFor(question, 8) }); });
    await settle();
    await settle();
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizHistory[0]).toMatchObject({ correct: 8, total: 20 });
    expect(saved.quizAttempts).toBe(1);
  });

  it("cancels pending marking when its history entry is deleted and ignores a late result", async () => {
    const question = { ...essay, id: "delete-pending", prompt: "Explain the deleted pending answer." };
    const docId = "doc-incremental-delete-pending";
    await updateDocumentStudy(docId, current => appendQuizAttempt(current, attempt({
      id: "pending-delete", mode: "exam", examType: "standard", questions: [question],
      answers: ["Deleted answer snapshot."], correct: 0, total: 20,
      marking: { pending: [{ questionId: question.id, automaticRequests: 0, next: "auto" }] },
    })));
    const requests: TestScoreRequest[] = [];
    const pending = deferred<TestScoreOutcome>();
    const onScoreItem = vi.fn((request: TestScoreRequest) => {
      requests.push(request);
      return pending.promise;
    });
    await mounting(null, { docId, persist: true, tab: "quiz", onScoreItem });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(container.querySelector(".study-quiz-history-select") as HTMLButtonElement);
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].signal?.aborted).toBe(false);
    await click(button("Delete"));
    await settle();
    expect(requests[0].signal?.aborted).toBe(true);
    const deleted = await getDocumentStudy(docId);
    expect(deleted.quizHistory).toHaveLength(0);
    expect(deleted.quizAttempts).toBe(0);
    expect(deleted.activeTest).toBeNull();
    expect((await getStudyActivities()).filter(activity => activity.docId === docId)).toHaveLength(0);
    await act(async () => { pending.resolve({ ok: true, score: scoreFor(question, 8) }); });
    await settle();
    await settle();
    await settle();
    const afterLateResult = await getDocumentStudy(docId);
    expect(afterLateResult.quizHistory).toHaveLength(0);
    expect(afterLateResult.quizAttempts).toBe(0);
    expect((await getStudyActivities()).filter(activity => activity.docId === docId)).toHaveLength(0);
  });

  it("auto-generates a worked diagram when Explain opens and saves and reuses the ready figure", async () => {
    const docId = "doc-diagram-auto";
    const question = { ...drawing, id: "diagram-auto", prompt: "Draw and label a plant cell." };
    const first = deferred<ReferenceDiagramOutcome>();
    const second = deferred<ReferenceDiagramOutcome>();
    const requests: TestReferenceDiagramRequest[] = [];
    const onDiagram = vi.fn((request: TestReferenceDiagramRequest) => {
      requests.push(request);
      return requests.length === 1 ? first.promise : second.promise;
    });
    await seedReviewedAttempt(docId, completedDrawingAttempt(question));
    await openHistoryReview(docId, {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
    });
    let card = reviewCards()[0];
    await click(cardButton(card, "Explain"));
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].question.id).toBe(question.id);
    expect(requests[0].route).toMatchObject({ id: "route-selected", selected: true });
    expect(card.textContent).toContain("Worked diagram");
    expect(card.textContent).toContain("Drawing a worked diagram...");
    expect(card.querySelector("figure")).toBeNull();
    expect(cardButton(card, "Regenerate")).toBeUndefined();

    await act(async () => {
      first.resolve(diagramResult("Gemini Vision", validDiagramSvg));
    });
    await settle();
    await settle();
    card = reviewCards()[0];
    const figure = card.querySelector("figure.study-reference-diagram");
    const image = figure?.querySelector("img");
    expect(figure).toBeTruthy();
    expect(image?.getAttribute("alt")).toBe("Worked diagram for: Draw and label a plant cell.");
    expect(image?.getAttribute("src")).toBe("blob:test-1");
    expect(figure?.textContent).toContain("Worked diagram");
    expect(figure?.textContent).toContain("AI-generated");
    expect(figure?.textContent).toContain("Gemini Vision");
    expect(figure?.textContent).toContain("Check against page 2.");
    expect(card.querySelector(".study-explain")?.textContent).toContain("A labelled animal cell shows");
    expect(createdObjectUrls[0].blob.type).toBe("image/svg+xml");
    expect(await createdObjectUrls[0].blob.text()).toContain("<svg");
    const stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(stored?.referenceDiagrams?.[question.id]).toMatchObject({
      status: "ready", model: "Gemini Vision",
    });

    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(requests).toHaveLength(1);
    expect(revokedObjectUrls).toContain("blob:test-1");
    expect(reviewCards()[0].querySelector("figure.study-reference-diagram img")?.getAttribute("src")).toBe("blob:test-2");

    await click(button("Regenerate"));
    await settle();
    expect(requests).toHaveLength(2);
    expect(reviewCards()[0].textContent).toContain("Drawing a worked diagram...");
    const updatedSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><circle cx="60" cy="50" r="30" fill="none" stroke="black"/><text x="20" y="105">Cell membrane</text></svg>';
    await act(async () => {
      second.resolve(diagramResult("Updated Model", updatedSvg));
    });
    await settle();
    await settle();
    const updatedFigure = reviewCards()[0].querySelector("figure.study-reference-diagram");
    expect(updatedFigure?.textContent).toContain("Updated Model");
    expect(updatedFigure?.querySelector("img")?.getAttribute("src")).toBe("blob:test-3");
    expect(revokedObjectUrls).toContain("blob:test-2");
    const updated = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(updated?.referenceDiagrams?.[question.id]).toMatchObject({ status: "ready", model: "Updated Model" });
  });

  it("waits for marking and serializes a diagram request ahead of a queued marking retry", async () => {
    const docId = "doc-diagram-queue";
    const firstQuestion = { ...drawing, id: "diagram-queue-first", prompt: "Draw a bacterial cell.", page: 1 };
    const secondQuestion = { ...drawing, id: "diagram-queue-second", prompt: "Draw a plant cell.", page: 3 };
    const firstScore = deferred<TestScoreOutcome>();
    const secondScore = deferred<TestScoreOutcome>();
    const scoreRequests: TestScoreRequest[] = [];
    const onScoreItem = vi.fn((request: TestScoreRequest) => {
      scoreRequests.push(request);
      return request.question.id === firstQuestion.id ? firstScore.promise : secondScore.promise;
    });
    const diagram = deferred<ReferenceDiagramOutcome>();
    const diagramRequests: TestReferenceDiagramRequest[] = [];
    const onDiagram = vi.fn((request: TestReferenceDiagramRequest) => {
      diagramRequests.push(request);
      return diagram.promise;
    });
    await seedReviewedAttempt(docId, attempt({
      id: "attempt-diagram-queue",
      mode: "exam",
      examType: "standard",
      paperId: "paper-exam-queue",
      questions: [firstQuestion, secondQuestion],
      answers: ["first drawing", "second drawing"],
      correct: 0,
      total: 40,
      scoreResults: [],
      marking: {
        pending: [
          { questionId: firstQuestion.id, automaticRequests: 0, next: "auto" },
          {
            questionId: secondQuestion.id, automaticRequests: 3, next: "manual",
            lastError: { message: "The model couldn't mark this answer. Try again.", code: "unreadable" },
          },
        ],
      },
    }));
    await openHistoryReview(docId, {
      onScoreItem,
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
    });
    expect(scoreRequests).toHaveLength(1);
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(reviewCards()[0].textContent).toContain("Worked diagram will start after marking finishes.");
    expect(diagramRequests).toHaveLength(0);

    await act(async () => {
      firstScore.resolve({ ok: true, score: scoreFor(firstQuestion, 10) });
    });
    await settle();
    await settle();
    expect(diagramRequests).toHaveLength(1);
    expect(scoreRequests).toHaveLength(1);
    expect(reviewCards()[0].textContent).toContain("Drawing a worked diagram...");

    await click(cardButton(reviewCards()[1], "Retry marking"));
    await settle();
    expect(scoreRequests).toHaveLength(1);

    await act(async () => {
      diagram.resolve(diagramResult());
    });
    await settle();
    await settle();
    expect(scoreRequests).toHaveLength(2);
    expect(scoreRequests[1].question.id).toBe(secondQuestion.id);
    await act(async () => {
      secondScore.resolve({ ok: true, score: scoreFor(secondQuestion, 5) });
    });
    await settle();
    await settle();
    const saved = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-diagram-queue");
    expect(saved?.marking).toBeUndefined();
    expect(saved?.correct).toBe(15);
    expect(saved?.referenceDiagrams?.[firstQuestion.id]).toMatchObject({ status: "ready", model: "Gemini Vision" });
  });

  it("prompts for a model without sending a request and starts when a model becomes ready", async () => {
    const docId = "doc-diagram-model";
    const question = { ...drawing, id: "diagram-model" };
    const onDiagram = vi.fn(async (_request: TestReferenceDiagramRequest): Promise<ReferenceDiagramOutcome> => diagramResult());
    const onOpenModels = vi.fn();
    const options: Parameters<typeof mounting>[1] = {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
      referenceDiagramReady: false,
      onOpenModels,
    };
    await seedReviewedAttempt(docId, completedDrawingAttempt(question));
    await openHistoryReview(docId, options);
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    const card = reviewCards()[0];
    expect(card.textContent).toContain("Download a model to generate a worked diagram for this question.");
    expect(card.querySelector("figure")).toBeNull();
    expect(onDiagram).not.toHaveBeenCalled();
    await click(cardButton(card, "Open Models"));
    expect(onOpenModels).toHaveBeenCalledTimes(1);

    await mounting(null, { docId, persist: true, ...options, referenceDiagramReady: true });
    await settle();
    await settle();
    expect(onDiagram).toHaveBeenCalledTimes(1);
    expect(reviewCards()[0].querySelector("figure.study-reference-diagram img")).toBeTruthy();
  });

  it("shows a saved failure without retrying automatically and retries only on request", async () => {
    const docId = "doc-diagram-failed";
    const question = { ...drawing, id: "diagram-failed" };
    const pending = deferred<ReferenceDiagramOutcome>();
    const onDiagram = vi.fn((_request: TestReferenceDiagramRequest) => pending.promise);
    const onOpenModels = vi.fn();
    await seedReviewedAttempt(docId, completedDrawingAttempt(question, {
      referenceDiagrams: {
        [question.id]: { status: "failed", reason: "invalid", createdAt: 10 },
      },
    }));
    await openHistoryReview(docId, {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
      onOpenModels,
    });
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    let card = reviewCards()[0];
    expect(card.textContent).toContain("The explanation above still applies. This model couldn't draw a usable worked diagram.");
    expect(cardButton(card, "Try again")).toBeTruthy();
    expect(cardButton(card, "Open Models")).toBeTruthy();
    expect(onDiagram).not.toHaveBeenCalled();
    await click(cardButton(card, "Open Models"));
    expect(onOpenModels).toHaveBeenCalledTimes(1);

    await click(cardButton(reviewCards()[0], "Try again"));
    await settle();
    expect(onDiagram).toHaveBeenCalledTimes(1);
    card = reviewCards()[0];
    expect(card.textContent).toContain("Drawing a worked diagram...");
    await act(async () => {
      pending.resolve(diagramResult());
    });
    await settle();
    await settle();
    expect(reviewCards()[0].querySelector("figure.study-reference-diagram img")).toBeTruthy();
    expect(reviewCards()[0].textContent).not.toContain("couldn't draw a usable worked diagram");
  });

  it("shows the no-model state without saving when a route is unavailable", async () => {
    const docId = "doc-diagram-route-unavailable";
    const question = { ...drawing, id: "diagram-route-unavailable" };
    const onDiagram = vi.fn(async (_request: TestReferenceDiagramRequest): Promise<ReferenceDiagramOutcome> => ({
      ok: false, reason: "unavailable",
    }));
    const onOpenModels = vi.fn();
    await seedReviewedAttempt(docId, completedDrawingAttempt(question));
    await openHistoryReview(docId, {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
      onOpenModels,
    });
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    await settle();
    const card = reviewCards()[0];
    expect(onDiagram).toHaveBeenCalledTimes(1);
    expect(card.querySelector("figure.study-reference-diagram")).toBeNull();
    expect(card.textContent).toContain("Download a model to generate a worked diagram for this question.");
    expect(cardButton(card, "Open Models")).toBeTruthy();
    await click(cardButton(card, "Open Models"));
    expect(onOpenModels).toHaveBeenCalledTimes(1);
    expect(onDiagram).toHaveBeenCalledTimes(1);
    const stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(stored?.referenceDiagrams).toBeUndefined();
  });

  it("keeps a valid diagram when regeneration fails and retries from the visible failure", async () => {
    const docId = "doc-diagram-regenerate";
    const question = { ...drawing, id: "diagram-regenerate" };
    const first = deferred<ReferenceDiagramOutcome>();
    const second = deferred<ReferenceDiagramOutcome>();
    const requests: TestReferenceDiagramRequest[] = [];
    const onDiagram = vi.fn((request: TestReferenceDiagramRequest) => {
      requests.push(request);
      return requests.length === 1 ? first.promise : second.promise;
    });
    await seedReviewedAttempt(docId, completedDrawingAttempt(question, {
      referenceDiagrams: {
        [question.id]: { status: "ready", svg: validDiagramSvg, model: "Original Model", createdAt: 10 },
      },
    }));
    await openHistoryReview(docId, {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
    });
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(onDiagram).not.toHaveBeenCalled();
    expect(reviewCards()[0].querySelector("figure.study-reference-diagram")?.textContent).toContain("Original Model");
    await click(button("Regenerate"));
    await settle();
    expect(onDiagram).toHaveBeenCalledTimes(1);
    expect(reviewCards()[0].textContent).toContain("Drawing a worked diagram...");
    await act(async () => {
      first.resolve({ ok: false, reason: "error" });
    });
    await settle();
    let card = reviewCards()[0];
    expect(card.querySelector("figure.study-reference-diagram img")).toBeTruthy();
    expect(card.textContent).toContain("Original Model");
    expect(card.textContent).toContain("The explanation above still applies. This model couldn't draw a usable worked diagram.");
    expect(cardButton(card, "Try again")).toBeTruthy();
    let stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(stored?.referenceDiagrams?.[question.id]).toMatchObject({ status: "ready", model: "Original Model" });
    expect(onDiagram).toHaveBeenCalledTimes(1);

    await click(cardButton(card, "Try again"));
    await settle();
    expect(onDiagram).toHaveBeenCalledTimes(2);
    await act(async () => {
      second.resolve(diagramResult("Updated Model"));
    });
    await settle();
    await settle();
    card = reviewCards()[0];
    expect(card.querySelector("figure.study-reference-diagram")?.textContent).toContain("Updated Model");
    expect(card.textContent).not.toContain("couldn't draw a usable worked diagram");
    stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(stored?.referenceDiagrams?.[question.id]).toMatchObject({ status: "ready", model: "Updated Model" });
  });

  it("treats an invalid saved diagram as unusable without rendering it or regenerating automatically", async () => {
    const docId = "doc-diagram-invalid-stored";
    const question = { ...drawing, id: "diagram-invalid-stored" };
    const pending = deferred<ReferenceDiagramOutcome>();
    const onDiagram = vi.fn((_request: TestReferenceDiagramRequest) => pending.promise);
    await seedReviewedAttempt(docId, completedDrawingAttempt(question, {
      referenceDiagrams: {
        [question.id]: {
          status: "ready", model: "Old Model", createdAt: 10,
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><script>alert(1)</script><rect x="1" y="1" width="5" height="5"/></svg>',
        },
      },
    }));
    await openHistoryReview(docId, {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
    });
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    const card = reviewCards()[0];
    expect(card.querySelector("figure.study-reference-diagram img")).toBeNull();
    expect(card.textContent).toContain("The explanation above still applies. This model couldn't draw a usable worked diagram.");
    expect(cardButton(card, "Try again")).toBeTruthy();
    expect(onDiagram).not.toHaveBeenCalled();
    await click(cardButton(card, "Try again"));
    await settle();
    expect(onDiagram).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ ok: false, reason: "error" });
    });
    await settle();
    await settle();
    const stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(stored?.referenceDiagrams?.[question.id]).toMatchObject({ status: "failed", reason: "error" });
  });

  it("drops a waiting diagram request when Explain closes and queues it again on reopen", async () => {
    const docId = "doc-diagram-waiting-drop";
    const question = { ...drawing, id: "diagram-waiting-drop" };
    const score = deferred<TestScoreOutcome>();
    const onScoreItem = vi.fn((_request: TestScoreRequest) => score.promise);
    const onDiagram = vi.fn(async (_request: TestReferenceDiagramRequest): Promise<ReferenceDiagramOutcome> => diagramResult());
    await seedReviewedAttempt(docId, attempt({
      id: "attempt-diagram-waiting-drop",
      mode: "exam",
      examType: "standard",
      paperId: "paper-exam-waiting-drop",
      questions: [question],
      answers: ["drawing answer"],
      correct: 0,
      total: question.marks,
      scoreResults: [],
      marking: { pending: [{ questionId: question.id, automaticRequests: 0, next: "auto" }] },
    }));
    await openHistoryReview(docId, {
      onScoreItem,
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
    });
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(reviewCards()[0].textContent).toContain("Worked diagram will start after marking finishes.");
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(reviewCards()[0].textContent).not.toContain("Worked diagram");
    await act(async () => {
      score.resolve({ ok: true, score: scoreFor(question, 8) });
    });
    await settle();
    await settle();
    expect(onDiagram).not.toHaveBeenCalled();
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    await settle();
    expect(onDiagram).toHaveBeenCalledTimes(1);
    expect(reviewCards()[0].querySelector("figure.study-reference-diagram img")).toBeTruthy();
  });

  it("lets an in-flight diagram finish and save after Explain closes", async () => {
    const docId = "doc-diagram-collapse-finish";
    const question = { ...drawing, id: "diagram-collapse-finish" };
    const pending = deferred<ReferenceDiagramOutcome>();
    const onDiagram = vi.fn((_request: TestReferenceDiagramRequest) => pending.promise);
    await seedReviewedAttempt(docId, completedDrawingAttempt(question));
    await openHistoryReview(docId, {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
    });
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(onDiagram).toHaveBeenCalledTimes(1);
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    await act(async () => {
      pending.resolve(diagramResult());
    });
    await settle();
    await settle();
    const stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(stored?.referenceDiagrams?.[question.id]).toMatchObject({ status: "ready" });
    expect(onDiagram).toHaveBeenCalledTimes(1);
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(reviewCards()[0].querySelector("figure.study-reference-diagram img")).toBeTruthy();
    expect(onDiagram).toHaveBeenCalledTimes(1);
  });

  it("aborts a running diagram on unmount and ignores a late result", async () => {
    const docId = "doc-diagram-unmount";
    const question = { ...drawing, id: "diagram-unmount" };
    const pending = deferred<ReferenceDiagramOutcome>();
    const requests: TestReferenceDiagramRequest[] = [];
    const onDiagram = vi.fn((request: TestReferenceDiagramRequest) => {
      requests.push(request);
      return pending.promise;
    });
    await seedReviewedAttempt(docId, completedDrawingAttempt(question));
    await openHistoryReview(docId, {
      onGenerateReferenceDiagram: onDiagram,
      resolveScoreRoutes: () => routes,
    });
    await click(cardButton(reviewCards()[0], "Explain"));
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].signal?.aborted).toBe(false);
    await act(async () => root.unmount());
    expect(requests[0].signal?.aborted).toBe(true);
    await act(async () => {
      pending.resolve(diagramResult());
    });
    await settle();
    const stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-drawing");
    expect(stored?.referenceDiagrams).toBeUndefined();
  });

  it("preserves a saved diagram when marking completes the pending attempt", async () => {
    const docId = "doc-diagram-marking-save";
    const question = { ...drawing, id: "diagram-marking-save" };
    const written = { ...essay, id: "essay-marking-save", prompt: "Explain the cell membrane." };
    const pending = deferred<TestScoreOutcome>();
    const onScoreItem = vi.fn((_request: TestScoreRequest) => pending.promise);
    await seedReviewedAttempt(docId, attempt({
      id: "attempt-diagram-marking-save",
      mode: "exam",
      examType: "standard",
      paperId: "paper-exam-marking-save",
      questions: [question, written],
      answers: [{ dataUrl: "data:image/png;base64,learner", text: "" }, "A lipid bilayer."],
      correct: 0,
      total: question.marks + written.marks,
      scoreResults: [],
      referenceDiagrams: {
        [question.id]: { status: "ready", svg: validDiagramSvg, model: "Saved Model", createdAt: 10 },
      },
      marking: { pending: [{ questionId: written.id, automaticRequests: 0, next: "auto" }] },
    }));
    await openHistoryReview(docId, { onScoreItem, resolveScoreRoutes: () => routes });
    expect(onScoreItem).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ ok: true, score: scoreFor(written, 9) });
    });
    await settle();
    await settle();
    const stored = (await getDocumentStudy(docId)).quizHistory.find(item => item.id === "attempt-diagram-marking-save");
    expect(stored?.marking).toBeUndefined();
    expect(stored?.referenceDiagrams?.[question.id]).toMatchObject({ status: "ready", model: "Saved Model" });
  });

  it("shows an explicit label instruction and effective marks for a labelled drawing", async () => {
    const drawing: ExamQuestion = {
      id: "drawing-labelled",
      kind: "drawing",
      section: "practical",
      prompt: "Draw the structure of the heart.",
      page: 1,
      source: "The heart has four chambers.",
      marks: 20,
      explanation: "A labelled drawing shows the chambers.",
      rubricId: "drawing-biology",
      labelsRequired: true,
      imageAnswer: true,
    };
    await startExam(examPaperFor([drawing]), { imageScoringSupported: false });
    expect(container.textContent).toContain("20 marks");
    expect(container.textContent).toContain("Label your drawing clearly.");
    expect(container.textContent).toContain("vision-capable");
    expect(container.textContent).not.toContain("Gemini, OpenRouter, or a custom endpoint");
  });

  it("shows the applicable drawing total and no label instruction when labels are not required", async () => {
    const drawing: ExamQuestion = {
      id: "drawing-unlabelled",
      kind: "drawing",
      section: "practical",
      prompt: "Draw the structure of the heart.",
      page: 1,
      source: "The heart has four chambers.",
      marks: 20,
      explanation: "A drawing shows the chambers.",
      rubricId: "drawing-biology",
      labelsRequired: false,
      imageAnswer: true,
    };
    await startExam(examPaperFor([drawing]));
    expect(container.textContent).toContain("15 marks");
    expect(container.textContent).not.toContain("Label your drawing clearly.");
  });

  it("normalizes an older saved paper's marks for a new run without rewriting the saved paper", async () => {
    const docId = "doc-legacy-paper-run";
    const legacyQuestion = { ...essay, id: "legacy-essay-run", marks: 20 };
    const legacyPaper: ExamPaper = {
      ...paperFor([legacyQuestion]),
      id: "legacy-paper",
      mode: "exam",
      examType: "standard",
      title: "Legacy paper",
      blueprint: { objective: 0, theory: 1, practical: 0 },
      totalMarks: 20,
    };
    await updateDocumentStudy(docId, current => ({ ...current, paper: legacyPaper, quizLimit: 1 }));
    const onScoreItem = vi.fn(async (): Promise<TestScoreOutcome> => ({ ok: false, error: "unused" }));
    await mounting(null, { docId, persist: true, onScoreItem });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(button("Start examination"));
    await settle();
    expect(container.textContent).toContain("50 marks");
    expect(((await getDocumentStudy(docId)).activeTest?.questions[0] as ExamQuestion | undefined)?.marks).toBe(50);
    await click(button("End"));
    await settle();
    expect(onScoreItem).not.toHaveBeenCalled();
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ correct: 0, total: 50 });
    expect(saved.paper?.questions[0].marks).toBe(20);
    expect(saved.paper?.totalMarks).toBe(20);
  });

  it("retaking a quiz updates the same attempt and activity instead of adding another result", async () => {
    const docId = "doc-retake-quiz";
    const paper: ExamPaper = { ...paperFor([mcq]), id: "paper-retake-quiz", title: "Practice quiz" };
    await mounting({ tab: "quiz", id: 1 }, { docId, persist: true, paper });
    await settle();
    await click(button("Start quiz"));
    await click(button("Alpha"));
    await click(button("End"));
    await settle();
    const first = await getDocumentStudy(docId);
    expect(first.quizHistory).toHaveLength(1);
    expect(first.quizHistory[0]).toMatchObject({ correct: 1, total: 1 });
    expect(first.quizAttempts).toBe(1);
    const attemptId = first.quizHistory[0].id;

    await click(button("Retake"));
    await settle();
    await click(button("Beta"));
    await click(button("End"));
    await settle();
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ id: attemptId, correct: 0, total: 1 });
    expect(saved.quizAttempts).toBe(1);
    expect(saved.activeTest).toBeNull();
    expect(container.querySelector(".test-achievement .ach-marks strong")?.textContent).toBe("0/1");
    const activities = (await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "quiz");
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ attemptId, correct: 0, total: 1 });
  });

  it("revisiting and starting a completed examination updates its older result", async () => {
    const docId = "doc-revisit-exam";
    const paper = examPaperFor([mcq]);
    await seedReviewedAttempt(docId, attempt({
      id: "revisit-exam", mode: "exam", examType: "standard", paperId: paper.id,
      questions: [mcq], answers: [1], correct: 0, total: 1, completedAt: 10,
    }));
    await mounting(null, { docId, persist: true });
    await settle();
    await click(button("Practice examination"));
    await click(button("Standard"));
    await settle();
    await click(button("Start examination"));
    await settle();
    await click(button("Alpha"));
    await click(button("End"));
    await settle();

    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ id: "revisit-exam", correct: 1, total: 1 });
    expect(saved.quizAttempts).toBe(1);
    const activities = (await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam");
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ attemptId: "revisit-exam", correct: 1, total: 1 });
  });

  it("records a separate result and activity for a newly generated paper", async () => {
    const docId = "doc-new-generated-paper";
    const paperA: ExamPaper = { ...paperFor([mcq]), id: "paper-new-a", title: "Practice quiz A" };
    const newQuestion = { ...mcq, id: "question-new-paper", prompt: "Which term is named in the new paper?" };
    const paperB: ExamPaper = { ...paperFor([newQuestion]), id: "paper-new-b", title: "Practice quiz B" };
    const generate = vi.fn()
      .mockResolvedValueOnce(paperA)
      .mockResolvedValueOnce(paperB);
    await mounting({ tab: "quiz", id: 1 }, { docId, persist: true, generate });
    await settle();
    await click(button("Start quiz"));
    await click(button("Alpha"));
    await click(button("End"));
    await settle();
    const first = await getDocumentStudy(docId);
    expect(first.quizHistory).toHaveLength(1);
    expect(first.quizHistory[0]).toMatchObject({ paperId: paperA.id, correct: 1, total: 1 });
    const firstId = first.quizHistory[0].id;

    await click(button("Make a new quiz"));
    await settle();
    await click(button("Start quiz"));
    await click(button("Alpha"));
    await click(button("End"));
    await settle();
    const saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(2);
    expect(new Set(saved.quizHistory.map(item => item.id)).size).toBe(2);
    expect(saved.quizHistory.find(item => item.id === firstId)).toMatchObject({ paperId: paperA.id, correct: 1, total: 1 });
    expect(saved.quizHistory.find(item => item.paperId === paperB.id)).toMatchObject({ correct: 1, total: 1 });
    expect(saved.quizAttempts).toBe(2);
    const activities = (await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "quiz");
    expect(activities).toHaveLength(2);
  });

  it("retaking a completed examination updates the same attempt through pending marking", async () => {
    const docId = "doc-retake-exam-pending";
    const question = { ...essay, id: "retake-essay", prompt: "Explain the retake clearly." };
    const paper = examPaperFor([question]);
    const outcomes: ReturnType<typeof deferred<TestScoreOutcome>>[] = [];
    const onScoreItem = vi.fn((_request: TestScoreRequest) => {
      const outcome = deferred<TestScoreOutcome>();
      outcomes.push(outcome);
      return outcome.promise;
    });
    await startExam(paper, { docId, persist: true, onScoreItem });
    await typeInto(container.querySelector("textarea")!, "First answer.");
    await click(button("Finish examination"));
    await settle();
    expect(outcomes).toHaveLength(1);
    let pendingState = await getDocumentStudy(docId);
    expect(pendingState.quizHistory).toHaveLength(1);
    expect(pendingState.quizAttempts).toBe(0);
    const attemptId = pendingState.quizHistory[0].id;
    await act(async () => {
      outcomes[0].resolve({ ok: true, score: scoreFor(question, 8) });
    });
    await settle();
    await settle();
    let saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ id: attemptId, correct: 8, total: 50 });
    expect(saved.quizAttempts).toBe(1);
    let activities = (await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam");
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ attemptId, correct: 8, total: 50 });

    await click(button("Retake"));
    await settle();
    await typeInto(container.querySelector("textarea")!, "Second answer.");
    await click(button("Finish examination"));
    await settle();
    expect(outcomes).toHaveLength(2);
    pendingState = await getDocumentStudy(docId);
    expect(pendingState.quizHistory).toHaveLength(1);
    expect(pendingState.quizHistory[0]).toMatchObject({ id: attemptId, marking: { pending: [expect.objectContaining({ questionId: question.id })] } });
    expect(pendingState.quizAttempts).toBe(0);
    activities = (await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam");
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ attemptId, correct: 8, total: 50 });

    await act(async () => {
      outcomes[1].resolve({ ok: true, score: scoreFor(question, 15) });
    });
    await settle();
    await settle();
    saved = await getDocumentStudy(docId);
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ id: attemptId, correct: 15, total: 50 });
    expect(saved.quizHistory[0].marking).toBeUndefined();
    expect(saved.quizAttempts).toBe(1);
    expect(saved.lastAttempt).toMatchObject({ correct: 15, total: 50 });
    activities = (await getStudyActivities()).filter(activity => activity.docId === docId && activity.kind === "exam");
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ attemptId, correct: 15, total: 50 });
  });

  it("keeps the retake target when an unfinished retake is restored after reload", async () => {
    const docId = "doc-retake-restore";
    const paper: ExamPaper = { ...paperFor([mcq]), id: "paper-retake-restore", title: "Practice quiz" };
    await mounting({ tab: "quiz", id: 1 }, { docId, persist: true, paper });
    await settle();
    await click(button("Start quiz"));
    await click(button("Alpha"));
    await click(button("End"));
    await settle();
    const first = await getDocumentStudy(docId);
    const attemptId = first.quizHistory[0].id;

    await click(button("Retake"));
    await settle();
    expect((await getDocumentStudy(docId)).activeTest?.attemptId).toBe(attemptId);
    await reopenStudyTools(docId);
    expect(container.textContent).toContain("Which term is named in the passage?");
    await click(button("Beta"));
    await click(button("End"));
    await settle();
    const saved = await getDocumentStudy(docId);
    expect(saved.activeTest).toBeNull();
    expect(saved.quizHistory).toHaveLength(1);
    expect(saved.quizHistory[0]).toMatchObject({ id: attemptId, correct: 0, total: 1 });
    expect(saved.quizAttempts).toBe(1);
  });
});

describe("resumable tests", () => {
  const resumable = {
    version: 1 as const,
    mode: "quiz" as const,
    examType: "basic" as const,
    questions: [mcq, objective],
    answers: [1, null],
    questionIndex: 0,
    timer: { remainingMs: 120_000, endAt: null, suggestedMs: 120_000, minutes: 2, elapsedMs: 5000 },
  };
  const remount = async (docId: string) => {
    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await mounting(null, { docId, persist: true });
    await settle();
  };

  it("restores an unfinished test with its selected answer and paused timer", async () => {
    await updateDocumentStudy("doc-resume-view", current => ({ ...current, activeTest: resumable }));
    await mounting(null, { docId: "doc-resume-view", persist: true });
    await settle();
    expect(container.textContent).toContain("Which term is named in the passage?");
    expect(container.querySelector(".study-choices .wrong")?.textContent).toContain("Beta");
    expect(container.querySelector('[role="timer"]')?.getAttribute("aria-label")).toContain("2 minutes 0 seconds remaining");
    expect(button("Start quiz")).toBeUndefined();
    expect(button("Next")).toBeTruthy();
  });

  it("saves answers and the current question, then resumes on remount", async () => {
    const docId = "doc-resume-progress";
    await mounting({ tab: "quiz", id: 1 }, { docId, persist: true, paper: paperFor([mcq, objective]) });
    await settle();
    await click(button("Start quiz"));
    await settle();
    expect((await getDocumentStudy(docId)).activeTest).toMatchObject({
      questionIndex: 0, mode: "quiz", examType: "basic",
    });
    await click(button("Beta"));
    await settle();
    expect((await getDocumentStudy(docId)).activeTest).toMatchObject({ answers: [1], questionIndex: 0 });
    await click(button("Next"));
    await settle();
    expect((await getDocumentStudy(docId)).activeTest).toMatchObject({ answers: [1], questionIndex: 1 });

    await remount(docId);
    expect(container.textContent).toContain("Name the process described in the passage.");
    expect(button("Start quiz")).toBeUndefined();
  });

  it("keeps the saved test until cancellation is confirmed", async () => {
    const docId = "doc-resume-cancel";
    await updateDocumentStudy(docId, current => ({ ...current, activeTest: resumable }));
    await mounting(null, { docId, persist: true });
    await settle();
    await click(button("Cancel"));
    expect(document.body.textContent).toContain("Your answers will be discarded");
    expect((await getDocumentStudy(docId)).activeTest).not.toBeNull();
    await click(dialogButton("Keep working"));
    expect((await getDocumentStudy(docId)).activeTest).not.toBeNull();
    await click(button("Cancel"));
    await click(dialogButton("Yes, Cancel"));
    await settle();
    expect((await getDocumentStudy(docId)).activeTest).toBeNull();
  });

  it("resumes a running timer against its deadline and keeps accumulated time", async () => {
    const now = Date.now();
    const docId = "doc-resume-running";
    await updateDocumentStudy(docId, current => ({
      ...current,
      activeTest: {
        ...resumable,
        timer: { remainingMs: 5_000, endAt: now + 90_000, suggestedMs: 120_000, minutes: 2, elapsedMs: 12_000 },
      },
    }));
    await mounting(null, { docId, persist: true });
    await settle();
    const label = container.querySelector('[role="timer"]')?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/^1 minutes \d\d seconds remaining$/);
    await click(button("Next"));
    await settle();
    const saved = (await getDocumentStudy(docId)).activeTest;
    expect(saved?.questionIndex).toBe(1);
    expect(saved?.timer.endAt).toBeGreaterThan(now + 60_000);
    expect(saved?.timer.elapsedMs).toBeGreaterThanOrEqual(12_000);
  });

  it("keeps unfinished tests per document when switching documents", async () => {
    await updateDocumentStudy("doc-switch-a", current => ({ ...current, activeTest: resumable }));
    const bPaper = paperFor([{ ...mcq, id: "b-mcq", prompt: "Document B question." }]);
    await updateDocumentStudy("doc-switch-b", current => ({ ...current, paper: bPaper, quizLimit: 1 }));
    await mounting(null, { docId: "doc-switch-a", persist: true });
    await settle();
    expect(container.textContent).toContain("Which term is named in the passage?");

    await mounting(null, { docId: "doc-switch-b", persist: true });
    await settle();
    expect(container.textContent).not.toContain("Which term is named in the passage?");
    expect(button("Next")).toBeUndefined();
    await click(button("Start quiz"));
    await settle();
    expect(container.textContent).toContain("Document B question.");
    expect(container.textContent).not.toContain("Which term is named in the passage?");

    await mounting(null, { docId: "doc-switch-a", persist: true });
    await settle();
    expect(container.textContent).toContain("Which term is named in the passage?");
    expect(container.textContent).not.toContain("Document B question.");
    expect(container.querySelector(".study-choices .wrong")?.textContent).toContain("Beta");
    expect((await getDocumentStudy("doc-switch-a")).activeTest?.answers).toEqual([1, null]);
    expect((await getDocumentStudy("doc-switch-b")).activeTest?.questions[0].id).toBe("b-mcq");

    await mounting(null, { docId: "doc-switch-b", persist: true });
    await settle();
    expect(container.textContent).toContain("Document B question.");
    expect(container.textContent).not.toContain("Which term is named in the passage?");
  });

  it("fails closed when saved test progress is malformed", async () => {
    const { updateStudyRecord } = await import("./recent");
    const docId = "doc-resume-broken";
    const broken = {
      ...emptyDocumentStudy(docId),
      id: `document:${docId}`,
      activeTest: { ...resumable, questionIndex: 9 },
    };
    await updateStudyRecord(`document:${docId}`, () => broken as never);
    await mounting(null, { docId, persist: true });
    await settle();
    expect(container.textContent).toContain("Saved test progress is invalid");
    expect(button("Start quiz")).toBeUndefined();
  });

  it("fails closed and keeps malformed saved pending marking", async () => {
    const { getStudyRecord, updateStudyRecord } = await import("./recent");
    const docId = "doc-pending-broken";
    const broken = {
      ...emptyDocumentStudy(docId),
      id: `document:${docId}`,
      quizHistory: [attempt({
        id: "broken-pending", mode: "exam", examType: "standard", questions: [essay],
        answers: ["Saved answer."], correct: 0, total: 20,
        marking: { pending: [{ questionId: "missing-question", automaticRequests: 0, next: "auto" }] },
      })],
    };
    await updateStudyRecord(`document:${docId}`, () => broken as never);
    await mounting(null, { docId, persist: true });
    await settle();
    expect(container.textContent).toContain("Couldn't load saved study materials. Check storage access and try again.");
    expect(container.textContent).not.toContain("Saved answer.");
    expect(await getStudyRecord(`document:${docId}`)).toEqual(broken);
  });
});
