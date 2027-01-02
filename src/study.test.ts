import { beforeAll, describe, expect, it } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  buildFlashcards,
  buildQuiz,
  buildSummary,
  appendQuizAttempt,
  courseProgress,
  documentReadingPace,
  emptyDocumentStudy,
  getDocumentStudy,
  getStudyActivities,
  normalizeCourseUrl,
  normalizeTestAttempt,
  preserveReferenceDiagrams,
  recordStudyActivity,
  saveReferenceDiagram,
  studyInsights,
  updateDocumentStudy,
  type TestAttempt,
} from "./study";
import type { ReferenceDiagram } from "./referenceDiagram";

const source = [
  "[Page 12]",
  "Neural networks adjust model parameters during training.",
  "Gradient descent changes parameters to reduce the loss.",
  "Backpropagation calculates gradients using the chain rule.",
  "[Page 15]",
  "A learning rate controls how quickly each update changes the model.",
].join("\n");

beforeAll(() => {
  Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
});

describe("study material generation", () => {
  it("creates page-linked multiple choice questions and review cards from PDF text", () => {
    const quiz = buildQuiz(source);
    const cards = buildFlashcards(source);

    expect(quiz.length).toBeGreaterThan(0);
    expect(quiz[0].page).toBe(12);
    expect(quiz[0].choices[quiz[0].answer]).toBeTruthy();
    expect(quiz[0].explanation).toContain("Neural networks");
    expect(cards.length).toBeGreaterThan(0);
    expect(cards[0].page).toBe(12);
    expect(cards[0].back).toContain("training");
  });

  it("builds a concise summary and skips text that cannot form a useful question", () => {
    expect(buildSummary(source).length).toBeGreaterThan(0);
    expect(buildQuiz("[Page 1]\nShort text.")).toEqual([]);
    expect(buildFlashcards("[Page 1]\nShort text.")).toEqual([]);
  });

  it("summarizes plain lines without sentence punctuation", () => {
    const lines = ["[Page 1]", "photosynthesis makes glucose from sunlight", "chlorophyll absorbs light in leaves", "glucose stores chemical energy"];
    expect(buildSummary(lines.join("\n")).length).toBeGreaterThan(0);
  });

  it("makes flashcards with a bare term and a short definition", () => {
    const cards = buildFlashcards("[Page 1]\nEntropy is a measure of disorder in a system.\nA cell is the smallest unit of life.");
    expect(cards[0].front).toBe("Entropy");
    expect(cards[0].back.length).toBeLessThan(120);
    expect(cards[0].back).not.toContain("What does");
    expect(cards[0].back).toContain("measure of disorder");
  });

  it("does not turn page headings into flashcard terms", () => {
    const cards = buildFlashcards("[Page 1]\nIntroduction: Photosynthesis is the process by which plants convert light into chemical energy.");
    expect(cards[0].front).toBe("Photosynthesis");
    expect(cards[0].back).toContain("convert light");
  });

  it("finds the real term when a heading precedes it", () => {
    const cards = buildFlashcards("[Page 1]\nOverview\nThe mitochondrion is the organelle that releases energy.");
    expect(cards[0].front).toBe("mitochondrion");
  });

  it("skips structural captions that are not concepts", () => {
    const cards = buildFlashcards("[Page 1]\nFigure 2 shows the stages of mitosis.\nLearning objectives\nStudents will compare plant and animal cells.");
    expect(cards.some(card => /figure|objectives|students/i.test(card.front))).toBe(false);
  });
  it("reuses a saved summary when making cards", () => {
    const cards = buildFlashcards("[Page 1]\nOrdinary paragraph with other words here.", 24, ["Mitochondria is the organelle that releases energy."]);
    expect(cards.some(card => card.front === "Mitochondria")).toBe(true);
  });

  it("reuses a saved summary when making quiz questions", () => {
    const quiz = buildQuiz("[Page 1]\nOrdinary paragraph with other words here.", 8, ["Mitochondria is the organelle that releases energy."]);
    expect(quiz.some(question => question.explanation.includes("Mitochondria"))).toBe(true);
  });

  it("keeps page references and hints on study material", () => {
    const summary = buildSummary(source);
    expect(summary[0]).toMatchObject({ text: expect.any(String), page: expect.any(Number) });
    expect(buildQuiz(source)[0].hint).toBeTruthy();
    expect(buildFlashcards(source)[0].hint).toBeTruthy();
  });

  it("lists saved conversations newest first", async () => {
    const { saveAiHistory, listAiConversations } = await import("./recent");
    await saveAiHistory("one", [{ role: "user", content: "old question" }], 0);
    await saveAiHistory("two", [{ role: "user", content: "new question" }], 0);
    const list = await listAiConversations();
    expect(list[0].preview).toBe("new question");
    expect(list.some(entry => entry.preview === "old question")).toBe(true);
  });

  it("keeps quiz history newest first and caps it", () => {
    let study = emptyDocumentStudy("pdf-1");
    for (let index = 0; index < 22; index++) {
      study = appendQuizAttempt(study, {
        id: `attempt-${index}`,
        questions: [],
        answers: [],
        correct: index,
        total: 10,
        completedAt: index,
        durationMs: 1000,
      });
    }
    expect(study.quizHistory).toHaveLength(20);
    expect(study.quizAttempts).toBe(22);
    expect(study.quizHistory[0].id).toBe("attempt-21");
    expect(study.quizHistory[0].correct).toBe(21);
    expect(study.lastAttempt).toMatchObject({ correct: 21, total: 10 });
  });

  it("keeps a pending attempt out of completed counters and retains it past the completed cap", async () => {
    const pending: TestAttempt = {
      id: "pending-1",
      mode: "exam",
      examType: "standard",
      questions: [{
        id: "q-written", kind: "theory", prompt: "Explain", page: 1, marks: 10, section: "theory", rubricId: "theory-short",
        source: "Source text", explanation: "Explanation",
      }],
      answers: ["An answer"],
      correct: 0,
      total: 5,
      completedAt: 500,
      durationMs: 1000,
      scoreResults: [],
      criterionScores: [],
      sectionScores: { theory: { correct: 0, total: 5 } },
      modelAssisted: false,
      imageScoringCount: 0,
      marking: { pending: [{ questionId: "q-written", automaticRequests: 3, next: "auto" as const }] },
    };
    let study = appendQuizAttempt(emptyDocumentStudy("doc-pending"), pending);
    expect(study.quizAttempts).toBe(0);
    expect(study.lastAttempt).toBeNull();
    expect(study.quizHistory[0].marking).toEqual(pending.marking);
    for (let index = 0; index < 22; index++) {
      study = appendQuizAttempt(study, {
        id: `complete-${index}`, questions: [], answers: [], correct: 1, total: 2, completedAt: 600 + index, durationMs: 1000,
      });
    }
    expect(study.quizAttempts).toBe(22);
    expect(study.quizHistory.some(attempt => attempt.id === "pending-1")).toBe(true);
    expect(study.quizHistory.filter(attempt => attempt.marking)).toHaveLength(1);
    const saved = await updateDocumentStudy("doc-pending", () => study);
    expect(saved.quizHistory.some(attempt => attempt.id === "pending-1")).toBe(true);
    expect((await getDocumentStudy("doc-pending")).quizHistory.some(attempt => attempt.id === "pending-1")).toBe(true);
  });

  it("counts a pending attempt as one completed attempt when its last mark is saved", () => {
    const pending: TestAttempt = {
      id: "pending-2", mode: "exam", examType: "standard",
      questions: [{
        id: "q1", kind: "theory", prompt: "Explain", page: 1, marks: 10, section: "theory",
        rubricId: "theory-short", source: "Source text", explanation: "Explanation",
      }],
      answers: ["An answer"], correct: 0, total: 10, completedAt: 10, durationMs: 1000,
      criterionScores: [], scoreResults: [], modelAssisted: false, imageScoringCount: 0, sectionScores: {},
      marking: { pending: [{ questionId: "q1", automaticRequests: 1, next: "auto" }] },
    };
    let study = appendQuizAttempt(emptyDocumentStudy("doc-pending-2"), pending);
    study = appendQuizAttempt(study, { ...pending, correct: 7, marking: undefined });
    expect(study.quizAttempts).toBe(1);
    expect(study.lastAttempt).toMatchObject({ correct: 7, total: 10 });
    expect(study.quizHistory).toHaveLength(1);
    expect(study.quizHistory[0].marking).toBeUndefined();
  });

  it("updates a completed attempt in place and keeps the completed count balanced through a retake", () => {
    const question = {
      id: "q-retake", kind: "theory" as const, prompt: "Explain retake marking.", page: 1, marks: 20,
      section: "theory" as const, rubricId: "theory-short" as const, source: "Source text", explanation: "Explanation",
    };
    const completed = normalizeTestAttempt({
      id: "retake-target", mode: "exam", examType: "standard", paperId: "paper-retake",
      questions: [question], answers: ["First answer"], correct: 4, total: 20, completedAt: 100, durationMs: 1000,
      criterionScores: [], scoreResults: [], sectionScores: {}, modelAssisted: false, imageScoringCount: 0,
    });
    let study = appendQuizAttempt(emptyDocumentStudy("doc-retake-update"), completed);
    expect(study.quizAttempts).toBe(1);

    study = appendQuizAttempt(study, { ...completed, correct: 12, completedAt: 200, durationMs: 2000 });
    expect(study.quizHistory).toHaveLength(1);
    expect(study.quizHistory[0]).toMatchObject({ id: "retake-target", correct: 12, total: 20 });
    expect(study.quizAttempts).toBe(1);
    expect(study.lastAttempt).toMatchObject({ correct: 12, total: 20 });

    study = appendQuizAttempt(study, {
      ...completed,
      answers: ["Second answer"],
      completedAt: 300,
      marking: { pending: [{ questionId: "q-retake", automaticRequests: 0, next: "auto" as const }] },
    });
    expect(study.quizHistory).toHaveLength(1);
    expect(study.quizHistory[0]).toMatchObject({
      id: "retake-target", answers: ["Second answer"],
      marking: { pending: [{ questionId: "q-retake", automaticRequests: 0, next: "auto" }] },
    });
    expect(study.quizAttempts).toBe(0);
    expect(study.lastAttempt).toMatchObject({ correct: 12, total: 20 });

    study = appendQuizAttempt(study, {
      ...completed, answers: ["Second answer"], correct: 15, completedAt: 400, durationMs: 2500,
    });
    expect(study.quizHistory).toHaveLength(1);
    expect(study.quizHistory[0]).toMatchObject({ id: "retake-target", correct: 15, total: 20 });
    expect(study.quizHistory[0].marking).toBeUndefined();
    expect(study.quizAttempts).toBe(1);
    expect(study.lastAttempt).toMatchObject({ correct: 15, total: 20 });
  });

  it("collapses legacy duplicate attempts for the same paper when a retake is saved", () => {
    const question = {
      id: "q-duplicate", kind: "theory" as const, prompt: "Explain duplicate repairs.", page: 1, marks: 20,
      section: "theory" as const, rubricId: "theory-short" as const, source: "Source text", explanation: "Explanation",
    };
    const older = normalizeTestAttempt({
      id: "older-duplicate", mode: "exam", examType: "standard", paperId: "paper-duplicate",
      questions: [question], answers: ["Older answer"], correct: 4, total: 20, completedAt: 100, durationMs: 1000,
      criterionScores: [], scoreResults: [], sectionScores: {}, modelAssisted: false, imageScoringCount: 0,
    });
    const newer = normalizeTestAttempt({
      ...older, id: "newer-duplicate", answers: ["Newer answer"], correct: 8, completedAt: 200,
    });
    const legacy = {
      ...emptyDocumentStudy("doc-duplicate-repair"),
      quizHistory: [newer, older],
      quizAttempts: 2,
      lastAttempt: { correct: 8, total: 20, completedAt: 200 },
    };
    const updated = appendQuizAttempt(legacy, { ...older, correct: 15, completedAt: 300 });

    expect(updated.quizHistory).toHaveLength(1);
    expect(updated.quizHistory[0]).toMatchObject({ id: "older-duplicate", correct: 15, total: 20 });
    expect(updated.quizAttempts).toBe(1);
    expect(updated.lastAttempt).toMatchObject({ correct: 15, total: 20 });
  });

  it("replaces saved activity for the same attempt instead of counting a retake twice", async () => {
    const docId = "doc-activity-retake";
    await recordStudyActivity({
      kind: "quiz", docId, attemptId: "activity-attempt", paperId: "paper-activity",
      at: 1_000, durationMs: 1_000, correct: 0, total: 1, mode: "quiz", examType: "basic",
    });
    await recordStudyActivity({
      kind: "quiz", docId, attemptId: "activity-attempt", paperId: "paper-activity",
      at: 2_000, durationMs: 2_000, correct: 1, total: 1, mode: "quiz", examType: "basic",
    });
    await recordStudyActivity({
      kind: "quiz", docId, attemptId: "other-attempt", paperId: "paper-other",
      at: 3_000, durationMs: 3_000, correct: 1, total: 1, mode: "quiz", examType: "basic",
    });

    const saved = (await getStudyActivities()).filter(event => event.docId === docId);
    expect(saved).toHaveLength(2);
    expect(saved.find(event => event.attemptId === "activity-attempt")).toMatchObject({
      paperId: "paper-activity", correct: 1, total: 1, at: 2_000, durationMs: 2_000,
    });
    const { updateStudyRecord } = await import("./recent");
    await updateStudyRecord<{ id: "analytics"; events: unknown[] }>("analytics", current => ({
      id: "analytics",
      events: (Array.isArray(current?.events) ? current.events : []).filter(event =>
        !event || typeof event !== "object" || (event as { docId?: string }).docId !== docId),
    }));
  });

  it("refuses pending marking that does not match an unanswered question", () => {
    const pending: TestAttempt = {
      id: "pending-shape", mode: "exam", examType: "standard",
      questions: [{
        id: "q-written", kind: "theory", prompt: "Explain", page: 1, marks: 10, section: "theory",
        rubricId: "theory-short", source: "Source text", explanation: "Explanation",
      }],
      answers: ["An answer"], correct: 0, total: 5, completedAt: 1, durationMs: 1,
      scoreResults: [], criterionScores: [], sectionScores: {}, modelAssisted: false, imageScoringCount: 0,
    };
    expect(() => normalizeTestAttempt({
      ...pending, marking: { pending: [{ questionId: "q-missing", automaticRequests: 0, next: "auto" as const }] },
    })).toThrow(/marking/i);
    expect(() => normalizeTestAttempt({
      ...pending,
      scoreResults: [{ questionId: "q-written", rubricId: "theory-short" as const, criterionScores: [], total: 5, max: 5, confidence: "high" as const, needsReview: false, note: "" }],
      marking: { pending: [{ questionId: "q-written", automaticRequests: 0, next: "auto" as const }] },
    })).toThrow(/marking/i);
  });

  it("keeps route identities longer than a fixed short limit", () => {
    const routeId = `local:${"http://127.0.0.1/".padEnd(512, "a")}:model`;
    const attempt = normalizeTestAttempt({
      id: "pending-route", mode: "exam", examType: "standard",
      questions: [{
        id: "q-written", kind: "theory", prompt: "Explain", page: 1, marks: 10, section: "theory",
        rubricId: "theory-short", source: "Source text", explanation: "Explanation",
      }],
      answers: ["An answer"], correct: 0, total: 5, completedAt: 1, durationMs: 1,
      scoreResults: [], criterionScores: [], sectionScores: {}, modelAssisted: false, imageScoringCount: 0,
      marking: { pending: [{ questionId: "q-written", automaticRequests: 1, next: "auto", rejectedRoutes: [routeId] }] },
    });
    expect(attempt.marking?.pending[0].rejectedRoutes).toEqual([routeId]);
  });

  it("refuses to overwrite malformed pending marking data", async () => {
    const { getStudyRecord, updateStudyRecord } = await import("./recent");
    const broken = {
      id: "document:doc-marking-broken", quiz: [], quizLimit: 8, quizAttempts: 0, paper: null, flashcards: [],
      summaries: [], summaryIndex: 0, lastAttempt: null, activeTest: null,
      quizHistory: [{
        id: "broken-pending", questions: [], answers: [], correct: 0, total: 1, completedAt: 1, durationMs: 1,
        marking: { pending: [{ questionId: "q1", automaticRequests: 99, next: "auto" }] },
      }],
    };
    await updateStudyRecord("document:doc-marking-broken", () => broken as never);
    await expect(getDocumentStudy("doc-marking-broken")).rejects.toThrow(/marking/i);
    await expect(updateDocumentStudy("doc-marking-broken", current => ({ ...current, quiz: [] }))).rejects.toThrow(/marking/i);
    expect(await getStudyRecord("document:doc-marking-broken")).toEqual(broken);
  });

  it("calculates course progress from reading, quiz scores, and reviewed cards", () => {
    const course = {
      id: "course-1",
      name: "Machine Learning",
      documents: [{ id: "pdf-1", name: "Lecture 4.pdf" }],
      links: [],
    };
    const study = {
      ...emptyDocumentStudy("pdf-1"),
      quiz: buildQuiz(source),
      lastAttempt: { correct: 1, total: 2, completedAt: 123 },
      flashcards: [
        { id: "reviewed", front: "Term", back: "Definition", page: 1, intervalDays: 1, dueAt: 100, reviews: 1 },
        { id: "new", front: "Term 2", back: "Definition 2", page: 1, intervalDays: 0, dueAt: 0, reviews: 0 },
      ],
    };
    const result = courseProgress(course, new Map([["pdf-1", { lastPage: 2, pages: 4 }]]),
      new Map([["pdf-1", study]]), 200);

    expect(result).toMatchObject({
      percent: 50,
      documents: 1,
      quizzes: 1,
      completedQuizzes: 1,
      cards: 2,
      reviewedCards: 1,
      dueCards: 1,
    });
  });

  it("summarizes measured weekly study time, reading speed, quiz results, and consistency", () => {
    const now = new Date(2025, 0, 15, 12).getTime();
    const atDaysAgo = (days: number) => now - days * 86_400_000;
    const activities = [
      {
        id: "read-now", kind: "reading" as const, docId: "pdf-1", at: atDaysAgo(0),
        durationMs: 3_600_000, pages: 20, wordsRead: 12_000, readingMs: 3_600_000,
      },
      { id: "quiz-yesterday", kind: "quiz" as const, docId: "pdf-1", at: atDaysAgo(1), durationMs: 1_800_000, correct: 8, total: 10 },
      { id: "review-now", kind: "flashcard" as const, docId: "pdf-1", at: atDaysAgo(0), durationMs: 60_000, remembered: true },
      { id: "read-last-week", kind: "reading" as const, docId: "pdf-1", at: atDaysAgo(8), durationMs: 7_200_000, pages: 30 },
      {
        id: "read-previous", kind: "reading" as const, docId: "pdf-1", at: atDaysAgo(45),
        durationMs: 6_000_000, pages: 15, wordsRead: 18_000, readingMs: 6_000_000,
      },
      { id: "outside-course", kind: "reading" as const, docId: "pdf-2", at: atDaysAgo(0), durationMs: 1_800_000, pages: 50 },
    ];

    expect(studyInsights(activities, new Set(["pdf-1"]), now)).toMatchObject({
      minutesThisWeek: 91,
      minutesLastWeek: 120,
      daysThisWeek: 2,
      currentStreak: 2,
      readingWpm: 200,
      readingWpmPrevious: 180,
      readingWpmSessions: 1,
      quizAccuracy: 80,
      quizAttempts: 1,
      reviewsThisWeek: 1,
    });
  });

  it("does not invent dashboard reading speed from legacy page counts", () => {
    const now = new Date(2025, 0, 15, 12).getTime();
    const insights = studyInsights([
      { id: "legacy", kind: "reading" as const, docId: "pdf-1", at: now, durationMs: 600_000, pages: 4 },
    ], new Set(["pdf-1"]), now);

    expect(insights.readingWpm).toBeNull();
    expect(insights.readingWpmPrevious).toBeNull();
    expect(insights.readingWpmSessions).toBe(0);
  });

  it("counts a current study streak beyond the seven-day chart window", () => {
    const now = new Date(2025, 0, 15, 12).getTime();
    const activities = Array.from({ length: 10 }, (_, daysAgo) => ({
      id: `review-${daysAgo}`,
      kind: "flashcard" as const,
      docId: "pdf-1",
      at: now - daysAgo * 86_400_000,
      durationMs: 0,
      remembered: true,
    }));

    expect(studyInsights(activities, new Set(["pdf-1"]), now)).toMatchObject({
      daysThisWeek: 7,
      currentStreak: 10,
    });
  });

  it("estimates document reading pace only from enough focused-reading data", () => {
    const activities = [
      { id: "read-a", kind: "reading" as const, docId: "pdf-1", at: 1, durationMs: 180_000, pages: 2 },
      { id: "read-b", kind: "reading" as const, docId: "pdf-1", at: 2, durationMs: 120_000, pages: 1 },
      { id: "read-other", kind: "reading" as const, docId: "pdf-2", at: 3, durationMs: 600_000, pages: 10 },
    ];

    expect(documentReadingPace(activities, "pdf-1")).toBe(5 / 3);
    expect(documentReadingPace(activities.slice(0, 1), "pdf-1")).toBeNull();
  });

  it("persists courses and study materials in the study store", async () => {
    const {
      getDocumentStudy,
      getStudyActivities,
      getStudyWorkspace,
      recordStudyActivity,
      updateDocumentStudy,
      updateStudyWorkspace,
    } = await import("./study");
    await updateStudyWorkspace(() => ({
      id: "workspace",
      courses: [{ id: "course-1", name: "Machine Learning", documents: [{ id: "pdf-1", name: "Lecture 4.pdf" }], links: [] }],
    }));
    await updateDocumentStudy("pdf-1", current => ({
      ...current,
      quiz: buildQuiz(source),
      flashcards: buildFlashcards(source),
    }));

    expect((await getStudyWorkspace()).courses[0].documents[0].name).toBe("Lecture 4.pdf");
    const saved = await getDocumentStudy("pdf-1");
    expect(saved.quiz.length).toBeGreaterThan(0);
    expect(saved.flashcards.length).toBeGreaterThan(0);

    await recordStudyActivity({
      kind: "quiz",
      docId: "pdf-1",
      at: 1_000,
      durationMs: 30_000,
      correct: 1,
      total: 2,
    });
    expect(await getStudyActivities()).toEqual([
      expect.objectContaining({ kind: "quiz", docId: "pdf-1", correct: 1, total: 2 }),
    ]);
  });
});

describe("course links", () => {
  it("accepts web addresses and refuses other schemes", () => {
    expect(normalizeCourseUrl(" https://example.com/notes ")).toBe("https://example.com/notes");
    expect(normalizeCourseUrl("http://localhost:5173/notes")).toBe("http://localhost:5173/notes");
    expect(normalizeCourseUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeCourseUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeCourseUrl("not a url")).toBeNull();
  });

  it("refuses to overwrite malformed saved course data with an empty workspace", async () => {
    const { updateStudyWorkspace } = await import("./study");
    const { getStudyRecord, updateStudyRecord } = await import("./recent");
    const broken = { id: "workspace", courses: "not-an-array" };
    await updateStudyRecord("workspace", () => broken as never);

    await expect(updateStudyWorkspace(workspace => ({
      ...workspace,
      courses: [...workspace.courses, { id: "new", name: "New", documents: [], links: [] }],
    }))).rejects.toThrow(/invalid/i);

    expect(await getStudyRecord("workspace")).toEqual(broken);
    await updateStudyRecord("workspace", () => ({ id: "workspace", courses: [] }));
  });

  it("persists course links and drops invalid saved records", async () => {
    const { getStudyWorkspace, updateStudyWorkspace } = await import("./study");
    await updateStudyWorkspace(() => ({
      id: "workspace",
      courses: [{
        id: "course-links",
        name: "Biology",
        documents: [],
        links: [
          { id: "link-1", name: "Notes", url: "https://example.com/notes" },
          { id: "bad", name: "Unsafe", url: "javascript:alert(1)" },
        ],
      }],
    }));
    const course = (await getStudyWorkspace()).courses.find(item => item.id === "course-links");
    expect(course?.links).toEqual([{ id: "link-1", name: "Notes", url: "https://example.com/notes" }]);
  });
});

describe("test attempts", () => {
  it("tags a legacy quiz attempt as a quiz with the basic exam type", () => {
    const tagged = normalizeTestAttempt({
      id: "legacy-quiz",
      questions: [],
      answers: [],
      correct: 3,
      total: 5,
      completedAt: 10,
      durationMs: 1000,
    });
    expect(tagged).toMatchObject({ id: "legacy-quiz", mode: "quiz", examType: "basic" });
    expect(tagged.criterionScores).toEqual([]);
    expect(tagged.scoreResults).toEqual([]);
    expect(tagged.imageScoringCount).toBe(0);
    expect(tagged.sectionScores).toEqual({});
  });

  it("keeps tagged exam attempts and saves them with the paper", async () => {
    const attempt = normalizeTestAttempt({
      id: "exam-attempt",
      mode: "exam",
      examType: "standard",
      questions: [],
      answers: [],
      correct: 14,
      total: 20,
      completedAt: 20,
      durationMs: 5000,
      paperId: "paper-1",
      imageScoringCount: 1,
    });
    const saved = await updateDocumentStudy("doc-exam", current => appendQuizAttempt({
      ...current,
      paper: {
        id: "paper-1", mode: "exam", examType: "standard",
        questions: [{ id: "q1", kind: "mcq", prompt: "p", page: 1, marks: 1 }],
      } as never,
    }, attempt));
    expect(saved.quizHistory[0]).toMatchObject({ mode: "exam", examType: "standard", paperId: "paper-1", imageScoringCount: 1 });
    expect((await getDocumentStudy("doc-exam")).quizHistory[0].mode).toBe("exam");
  });

  it("reports exam accuracy, per-type accuracy, criterion averages and image scoring", () => {
    const now = new Date(2025, 0, 15, 12).getTime();
    const at = now - 86_400_000;
    const insights = studyInsights([
      { id: "quiz", kind: "quiz" as const, docId: "pdf-1", at, durationMs: 60_000, correct: 4, total: 5 },
      { id: "basic", kind: "exam" as const, docId: "pdf-1", at, durationMs: 60_000, correct: 6, total: 10, examType: "basic" },
      {
        id: "standard", kind: "exam" as const, docId: "pdf-1", at, durationMs: 60_000, correct: 14, total: 20, examType: "standard",
        criterionScores: [
          { id: "coem-content", label: "Content", marks: 8, max: 10, evidence: "detailed" },
          { id: "coem-content", label: "Content", marks: 6, max: 10, evidence: "brief" },
        ],
        imageScoringCount: 1,
      },
    ], new Set(["pdf-1"]), now);

    expect(insights.quizAccuracy).toBe(80);
    expect(insights.examAccuracy).toBe(67);
    expect(insights.testAccuracy).toBe(69);
    expect(insights.testAttempts).toBe(3);
    expect(insights.quizAttempts).toBe(1);
    expect(insights.examAttempts).toBe(2);
    expect(insights.examByType.basic.accuracy).toBe(60);
    expect(insights.examByType.standard.accuracy).toBe(70);
    expect(insights.criterionAverages["coem-content"]).toMatchObject({ average: 70, max: 10, samples: 2 });
    expect(insights.imageScoringCount).toBe(1);
  });
});

describe("reference diagrams", () => {
  const drawingQuestion = (id: string) => ({
    id, kind: "drawing" as const, prompt: "Draw and label the diagram.", page: 1, marks: 5,
    section: "theory" as const, source: "Source text", explanation: "Explanation",
  });
  const ready: ReferenceDiagram = {
    status: "ready",
    svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
    model: "Test model",
    createdAt: 100,
  };
  const failed: ReferenceDiagram = { status: "failed", reason: "invalid", createdAt: 200 };
  const pendingAttempt = (): TestAttempt => ({
    id: "attempt-diagram", mode: "exam", examType: "standard",
    questions: [drawingQuestion("q-one"), drawingQuestion("q-two")],
    answers: ["First drawing", "Second drawing"], correct: 0, total: 10, completedAt: 10, durationMs: 1000,
    criterionScores: [], scoreResults: [], modelAssisted: false, imageScoringCount: 0, sectionScores: {},
    marking: { pending: [{ questionId: "q-one", automaticRequests: 1, next: "auto" }] },
    referenceDiagrams: { "q-one": ready },
  });

  it("normalizes diagram entries additively and drops invalid or unknown entries", () => {
    const legacy = normalizeTestAttempt({
      id: "legacy-no-diagrams", questions: [], answers: [], correct: 0, total: 0, completedAt: 1, durationMs: 1,
    });
    expect(legacy.referenceDiagrams).toBeUndefined();

    const attempt = normalizeTestAttempt({
      ...pendingAttempt(),
      referenceDiagrams: {
        "q-one": ready,
        "q-two": failed,
        "q-unknown": { ...ready, createdAt: 300 },
        "q-bad-ready": { status: "ready", svg: " ", model: "Model", createdAt: 1 },
        "q-bad-failed": { status: "failed", reason: "provider", createdAt: 1 },
        "q-bad-time": { status: "failed", reason: "error", createdAt: -1 },
      } as never,
    });
    expect(attempt.referenceDiagrams).toEqual({ "q-one": ready, "q-two": failed });
    expect(attempt.marking?.pending).toHaveLength(1);
  });

  it("round-trips diagrams and merges a new entry without changing marks or marking state", async () => {
    const id = "doc-diagram-merge";
    await updateDocumentStudy(id, current => appendQuizAttempt(current, pendingAttempt()));
    const saved = await updateDocumentStudy(id, current => saveReferenceDiagram(current, "attempt-diagram", "q-two", failed));
    const stored = saved.quizHistory[0];
    expect(stored.referenceDiagrams).toEqual({ "q-one": ready, "q-two": failed });
    expect(stored.marking).toEqual(pendingAttempt().marking);
    expect(stored.scoreResults).toEqual([]);
    expect(stored.answers).toEqual(["First drawing", "Second drawing"]);
    expect(stored.correct).toBe(0);
    expect(stored.total).toBe(10);
    expect(stored.completedAt).toBe(10);
    expect(stored.durationMs).toBe(1000);

    const loaded = (await getDocumentStudy(id)).quizHistory[0];
    expect(loaded.referenceDiagrams).toEqual({ "q-one": ready, "q-two": failed });
    expect(loaded.marking).toEqual(pendingAttempt().marking);
  });

  it("ignores diagram saves for a missing attempt, foreign question, or invalid entry", () => {
    const study = appendQuizAttempt(emptyDocumentStudy("doc-diagram-noop"), pendingAttempt());
    expect(saveReferenceDiagram(study, "missing-attempt", "q-one", failed)).toBe(study);
    expect(saveReferenceDiagram(study, "attempt-diagram", "q-foreign", failed)).toBe(study);
    expect(saveReferenceDiagram(study, "attempt-diagram", "q-two", { status: "ready" } as never)).toBe(study);
  });

  it("preserves stored diagrams when a pending attempt completes with a mark", () => {
    const storedPending = appendQuizAttempt(emptyDocumentStudy("doc-diagram-complete"), pendingAttempt());
    const marked = normalizeTestAttempt({
      ...pendingAttempt(),
      correct: 4, marking: undefined,
      referenceDiagrams: undefined,
    });
    const completed = appendQuizAttempt(storedPending, marked);
    expect(completed.quizHistory[0].referenceDiagrams).toEqual({ "q-one": ready });
    expect(completed.quizHistory[0].correct).toBe(4);
    expect(completed.quizHistory[0].marking).toBeUndefined();

    const stored = pendingAttempt();
    const merged = preserveReferenceDiagrams({
      ...marked,
      referenceDiagrams: { "q-two": failed },
    }, stored);
    expect(merged.referenceDiagrams).toEqual({ "q-one": ready, "q-two": failed });
    expect(merged.correct).toBe(4);
    expect(merged.marking).toBeUndefined();
  });
});

describe("active test sessions", () => {
  const activeTest = {
    version: 1 as const,
    mode: "exam" as const,
    examType: "standard" as const,
    questions: [{
      id: "active-q1",
      kind: "mcq" as const,
      section: "objective" as const,
      prompt: "Which term is named?",
      page: 2,
      source: "The passage names Alpha.",
      marks: 1,
      options: ["Alpha", "Beta"],
      correctIndex: 0,
      explanation: "Alpha is named on page 2.",
    }],
    answers: [1],
    questionIndex: 0,
    paperId: "paper-active",
    timer: { remainingMs: 120_000, endAt: 5_000, suggestedMs: 180_000, minutes: 3, elapsedMs: 60_000 },
  };

  it("round-trips one active test per document and accepts an explicit clear", async () => {
    const saved = await updateDocumentStudy("doc-active-roundtrip", current => ({ ...current, activeTest }));
    expect(saved.activeTest).toEqual(activeTest);
    expect((await getDocumentStudy("doc-active-roundtrip")).activeTest).toEqual(activeTest);

    const cleared = await updateDocumentStudy("doc-active-roundtrip", current => ({ ...current, activeTest: null }));
    expect(cleared.activeTest).toBeNull();
    expect((await getDocumentStudy("doc-active-roundtrip")).activeTest).toBeNull();
  });

  it("loads legacy study records without an active test", async () => {
    const { getStudyRecord, updateStudyRecord } = await import("./recent");
    const legacy = {
      id: "document:doc-active-legacy",
      quiz: [],
      quizLimit: 8,
      quizAttempts: 1,
      quizHistory: [],
      paper: null,
      flashcards: [],
      summaries: [],
      summaryIndex: 0,
      lastAttempt: { correct: 1, total: 1, completedAt: 10 },
    };
    await updateStudyRecord("document:doc-active-legacy", () => legacy as never);
    const loaded = await getDocumentStudy("doc-active-legacy");
    expect(loaded.activeTest).toBeNull();
    expect(loaded.lastAttempt).toEqual({ correct: 1, total: 1, completedAt: 10 });
    expect(await getStudyRecord("document:doc-active-legacy")).toEqual(legacy);
  });

  it("round-trips a retake target and rejects a malformed saved target", async () => {
    const { getStudyRecord, updateStudyRecord } = await import("./recent");
    const targeted = { ...activeTest, attemptId: "attempt-retake-target" };
    await updateDocumentStudy("doc-active-target", current => ({ ...current, activeTest: targeted }));
    expect((await getDocumentStudy("doc-active-target")).activeTest).toEqual(targeted);

    const docId = "doc-active-bad-target";
    const broken = {
      ...emptyDocumentStudy(docId),
      id: `document:${docId}`,
      quiz: [{ ...buildQuiz(source)[0] }],
      activeTest: { ...targeted, attemptId: 42 },
    };
    await updateStudyRecord(`document:${docId}`, () => broken as never);
    await expect(getDocumentStudy(docId)).rejects.toThrow(/test progress/i);
    expect(await getStudyRecord(`document:${docId}`)).toEqual(broken);
  });

  it("preserves a malformed active test and refuses to overwrite it", async () => {
    const { getStudyRecord, updateStudyRecord } = await import("./recent");
    const broken = {
      ...emptyDocumentStudy("doc-active-broken"),
      id: "document:doc-active-broken",
      quiz: [{ ...buildQuiz(source)[0] }],
      activeTest: { ...activeTest, questionIndex: 4 },
    };
    await updateStudyRecord("document:doc-active-broken", () => broken as never);

    await expect(getDocumentStudy("doc-active-broken")).rejects.toThrow(/test progress/i);
    await expect(updateDocumentStudy("doc-active-broken", current => ({ ...current, quiz: [] })))
      .rejects.toThrow(/test progress/i);
    expect(await getStudyRecord("document:doc-active-broken")).toEqual(broken);
  });
});

describe("course folder", () => {
  it("keeps a valid folder tree and drops malformed nodes", async () => {
    const { getStudyWorkspace, updateStudyWorkspace } = await import("./study");
    await updateStudyWorkspace(() => ({
      id: "workspace",
      courses: [{
        id: "folder-course", name: "Biology", documents: [], links: [],
        folder: {
          name: "Readings",
          tree: [
            { kind: "folder", id: "folder:module-1", name: "Module 1", path: "Module 1", children: [
              { kind: "file", id: "file:module-1/a.pdf", name: "a.pdf", path: "Module 1/a.pdf", documentId: "doc-a" },
            ] },
          ],
        },
      }],
    }));
    const course = (await getStudyWorkspace()).courses.find(item => item.id === "folder-course");
    expect(course?.folder?.name).toBe("Readings");
    expect(course?.folder?.tree[0]).toMatchObject({ kind: "folder", name: "Module 1" });
  });
});
