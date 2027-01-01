import { describe, expect, it } from "vitest";
import {
  emptyDocumentStudy,
  type DocumentStudy,
  type StudyActivity,
  type StudyCourse,
  type StudyDocument,
  type StudyQuestion,
  type TestAttempt,
} from "./study";
import { attemptSeriesKey, latestSeriesAttempts, summarizeAchievements } from "./testAchievement";
import {
  formatStudyDuration,
  learningRecommendations,
  MAX_RECOMMENDATIONS,
  nextRecommendationIndex,
} from "./learningHealth";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 4, 15, 12, 0, 0);

function question(id: string): StudyQuestion {
  return { id, prompt: `Question ${id}`, choices: ["A", "B"], answer: 0, explanation: "Because.", page: 1 };
}

function makeAttempt(overrides: Partial<TestAttempt> & Pick<TestAttempt, "id" | "correct" | "total">): TestAttempt {
  const { id, correct, total, ...rest } = overrides;
  return {
    mode: "quiz",
    examType: "basic",
    questions: [],
    answers: [],
    completedAt: NOW - DAY,
    durationMs: 60_000,
    criterionScores: [],
    scoreResults: [],
    modelAssisted: false,
    imageScoringCount: 0,
    sectionScores: {},
    ...rest,
    id,
    correct,
    total,
  };
}

function studyWith(...attempts: TestAttempt[]): DocumentStudy {
  return { ...emptyDocumentStudy("doc"), quizHistory: attempts };
}

const doc = (id: string, name: string): StudyDocument => ({ id, name });
const course = (id: string, name: string, documents: StudyDocument[]): StudyCourse => ({
  id,
  name,
  documents,
  links: [],
});
const reading = (docId: string, minutes: number, at = NOW - DAY): StudyActivity => ({
  id: `reading-${docId}-${at}`,
  kind: "reading",
  docId,
  at,
  durationMs: minutes * 60_000,
});

describe("achievement summary", () => {
  it("groups all completed attempts into earned tiers in descending order", () => {
    const studies = new Map<string, DocumentStudy>([
      ["os", studyWith(
        makeAttempt({ id: "p1", paperId: "paper-1", correct: 97, total: 100 }),
        makeAttempt({ id: "p2", paperId: "paper-2", correct: 91, total: 100 }),
        makeAttempt({ id: "s1", paperId: "paper-3", correct: 82, total: 100 }),
      )],
      ["net", studyWith(
        makeAttempt({ id: "p3", paperId: "paper-4", correct: 98, total: 100 }),
        makeAttempt({ id: "b1", paperId: "paper-5", correct: 75, total: 100 }),
      )],
    ]);
    const summary = summarizeAchievements(studies);
    expect(summary.total).toBe(5);
    expect(summary.tiers).toEqual([
      { tier: "platinum", label: "Platinum", count: 2 },
      { tier: "gold", label: "Gold", count: 1 },
      { tier: "silver", label: "Silver", count: 1 },
      { tier: "bronze", label: "Bronze", count: 1 },
    ]);
    expect(summary.tiers.map(tier => tier.tier)).not.toContain("steel");
    expect(summary.counts.steel).toBe(0);
    expect(summary.counts.slate).toBe(0);
  });

  it("replaces an earlier retake of the same paper with the latest tier", () => {
    const studies = new Map<string, DocumentStudy>([
      ["os", studyWith(
        makeAttempt({ id: "first", paperId: "paper-1", correct: 98, total: 100, completedAt: NOW - 2 * DAY }),
        makeAttempt({ id: "second", paperId: "paper-1", correct: 52, total: 100, completedAt: NOW - DAY }),
      )],
    ]);
    const summary = summarizeAchievements(studies);
    expect(summary.total).toBe(1);
    expect(summary.tiers).toEqual([{ tier: "slate", label: "Slate", count: 1 }]);
    expect(summary.counts.platinum).toBe(0);
  });

  it("replaces legacy attempts without paper ids by their question set", () => {
    const first = makeAttempt({
      id: "legacy-1",
      questions: [question("q1"), question("q2")],
      correct: 96,
      total: 100,
      completedAt: NOW - 3 * DAY,
    });
    const retake = makeAttempt({
      id: "legacy-2",
      questions: [question("q2"), question("q1")],
      correct: 84,
      total: 100,
      completedAt: NOW - 2 * DAY,
    });
    const otherPaper = makeAttempt({
      id: "legacy-3",
      questions: [question("q1"), question("q3")],
      correct: 92,
      total: 100,
      completedAt: NOW - DAY,
    });
    expect(attemptSeriesKey(first)).toBe(attemptSeriesKey(retake));
    expect(attemptSeriesKey(first)).not.toBe(attemptSeriesKey(otherPaper));

    const summary = summarizeAchievements(new Map([["os", studyWith(first, retake, otherPaper)]]));
    expect(summary.total).toBe(2);
    expect(summary.tiers).toEqual([
      { tier: "gold", label: "Gold", count: 1 },
      { tier: "silver", label: "Silver", count: 1 },
    ]);
  });

  it("keeps paper ids, test modes, and questionless attempts distinct", () => {
    const withPaper = makeAttempt({ id: "a", paperId: "paper-1", questions: [question("q1")], correct: 90, total: 100 });
    const samePaperDifferentQuestions = makeAttempt({ id: "b", paperId: "paper-1", questions: [question("q9")], correct: 90, total: 100 });
    const quiz = makeAttempt({ id: "c", mode: "quiz", questions: [question("q1")], correct: 90, total: 100 });
    const exam = makeAttempt({ id: "d", mode: "exam", questions: [question("q1")], correct: 90, total: 100 });
    const noPaper = makeAttempt({ id: "e", correct: 90, total: 100 });
    const otherNoPaper = makeAttempt({ id: "f", correct: 90, total: 100 });
    expect(attemptSeriesKey(withPaper)).toBe(attemptSeriesKey(samePaperDifferentQuestions));
    expect(attemptSeriesKey(quiz)).not.toBe(attemptSeriesKey(exam));
    expect(attemptSeriesKey(noPaper)).not.toBe(attemptSeriesKey(otherNoPaper));
  });

  it("returns an empty summary when no studies exist", () => {
    expect(summarizeAchievements(new Map())).toEqual({
      total: 0,
      tiers: [],
      counts: { platinum: 0, gold: 0, silver: 0, bronze: 0, steel: 0, slate: 0 },
    });
  });
});

describe("learning health recommendations", () => {
  it("puts due reviews first and caps the suggestions at three", () => {
    const documents = [doc("os", "Operating Systems.pdf"), doc("net", "Networks.pdf"), doc("db", "Databases.pdf")];
    const studies = new Map<string, DocumentStudy>([
      ["os", studyWith(makeAttempt({ id: "a", paperId: "pa", correct: 40, total: 100 }))],
      ["net", studyWith(makeAttempt({ id: "b", paperId: "pb", correct: 45, total: 100 }))],
      ["db", studyWith(makeAttempt({ id: "c", paperId: "pc", correct: 50, total: 100 }))],
    ]);
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", documents)],
      studies,
      activities: [],
      dueCards: 4,
      now: NOW,
    });
    expect(recommendations).toHaveLength(MAX_RECOMMENDATIONS);
    expect(recommendations[0]).toEqual({
      id: "review:due",
      text: "Clear 4 due reviews before your next reading session.",
    });
  });

  it("suggests rereading a weak file that has little recent reading time", () => {
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", [doc("os", "Operating Systems.pdf")])],
      studies: new Map([["os", studyWith(makeAttempt({ id: "a", paperId: "p1", correct: 50, total: 100 }))]]),
      activities: [],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "doc:os:reread",
      text: "Reread Operating Systems for 20 min before your next retake.",
    });
    expect(recommendations[0].id).toBe("doc:os:reread");
  });

  it("uses recent reading time for a weak file instead of asking for more reading", () => {
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", [doc("os", "Operating Systems.pdf")])],
      studies: new Map([["os", studyWith(makeAttempt({ id: "a", paperId: "p1", correct: 60, total: 100 }))]]),
      activities: [reading("os", 60)],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "doc:os:recall",
      text: "You've read Operating Systems for 1h. Try a quick recall test.",
    });
    expect(recommendations.some(item => item.text.includes("Reread Operating Systems"))).toBe(false);
  });

  it("turns recent reading into a first test when there are no recent test results", () => {
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", [doc("os", "Operating Systems.pdf")])],
      studies: new Map(),
      activities: [reading("os", 45)],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "doc:os:baseline",
      text: "You've read Operating Systems for 45 min. Take a short test.",
    });
    expect(recommendations).toContainEqual({
      id: "study:turn-reading",
      text: "Take a short test to turn reading into achievements.",
    });
  });

  it("uses whole-course performance and reading time", () => {
    const documents = [doc("os", "Operating Systems.pdf"), doc("net", "Networks.pdf")];
    const studies = new Map<string, DocumentStudy>([
      ["os", studyWith(makeAttempt({ id: "a", paperId: "p1", correct: 50, total: 100 }))],
    ]);
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", documents)],
      studies,
      activities: [reading("net", 120)],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "course:cs:recall",
      text: "You've spent 2h in Computer Science. Try quick recall before the next test.",
    });
  });

  it("asks for a focused reading block when a weak course has little reading time", () => {
    const documents = [doc("os", "Operating Systems.pdf"), doc("net", "Networks.pdf")];
    const studies = new Map<string, DocumentStudy>([
      ["os", studyWith(makeAttempt({ id: "a", paperId: "p1", correct: 50, total: 100 }))],
    ]);
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", documents)],
      studies,
      activities: [],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "course:cs:focus",
      text: "Set aside 25 min for Computer Science before its next test.",
    });
  });

  it("balances reading time across courses", () => {
    const recommendations = learningRecommendations({
      courses: [
        course("ca", "Course A", [doc("a", "Algebra.pdf")]),
        course("cb", "Course B", [doc("b", "Biology.pdf")]),
      ],
      studies: new Map(),
      activities: [reading("a", 120), reading("b", 5)],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "reading:courses:ca:cb",
      text: "You've read Course A for 2h. Give Course B 20 min next.",
    });
  });

  it("balances reading time across documents in one course", () => {
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", [
        doc("os", "Operating Systems.pdf"),
        doc("net", "Networks.pdf"),
      ])],
      studies: new Map(),
      activities: [reading("os", 60)],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "reading:docs:cs:net",
      text: "You've read Operating Systems for 1h. Give Networks 15 min next.",
    });
  });

  it("keeps a constructive maintenance nudge for strong recent scores", () => {
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", [doc("os", "Operating Systems.pdf")])],
      studies: new Map([["os", studyWith(makeAttempt({ id: "a", paperId: "p1", correct: 96, total: 100 }))]]),
      activities: [],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toContainEqual({
      id: "doc:os:maintain",
      text: "You're scoring 96% in Operating Systems. A 15-min read keeps it sharp.",
    });
  });

  it("ignores tests older than 30 days and reading older than 7 days", () => {
    const oldStudy = studyWith(makeAttempt({
      id: "a",
      paperId: "p1",
      correct: 40,
      total: 100,
      completedAt: NOW - 31 * DAY,
    }));
    const recommendations = learningRecommendations({
      courses: [course("cs", "Computer Science", [doc("os", "Operating Systems.pdf")])],
      studies: new Map([["os", oldStudy]]),
      activities: [reading("os", 90, NOW - 8 * DAY)],
      dueCards: 0,
      now: NOW,
    });
    expect(recommendations).toEqual([]);
  });
});

describe("pending test attempts in achievements", () => {
  it("ignores pending retakes until they complete and keeps the prior completed result", () => {
    const completed = makeAttempt({
      id: "completed-paper", paperId: "paper-1", correct: 8, total: 10, completedAt: NOW - DAY,
    });
    const pending = makeAttempt({
      id: "pending-paper", paperId: "paper-1", correct: 0, total: 10, completedAt: NOW,
      marking: { pending: [{ questionId: "q1", automaticRequests: 1, next: "auto" }] },
    });
    expect(latestSeriesAttempts([pending, completed]).map(attempt => attempt.id)).toEqual(["completed-paper"]);
    const priorOnly = new Map([["doc-1", { ...emptyDocumentStudy("doc-1"), quizHistory: [completed, pending] }]]);
    expect(summarizeAchievements(priorOnly).total).toBe(1);
    const pendingOnly = new Map([["doc-2", { ...emptyDocumentStudy("doc-2"), quizHistory: [pending] }]]);
    expect(summarizeAchievements(pendingOnly).total).toBe(0);
  });
});

describe("learning health helpers", () => {
  it("formats reading durations compactly", () => {
    expect(formatStudyDuration(0)).toBe("0 min");
    expect(formatStudyDuration(45.4)).toBe("45 min");
    expect(formatStudyDuration(60)).toBe("1h");
    expect(formatStudyDuration(90)).toBe("1h 30m");
    expect(formatStudyDuration(119.6)).toBe("2h");
  });

  it("picks the next suggestion without immediately repeating the current one", () => {
    expect(nextRecommendationIndex(1, 0, () => 0)).toBe(0);
    expect(nextRecommendationIndex(3, 0, () => 0)).toBe(1);
    expect(nextRecommendationIndex(3, 2, () => 0)).toBe(0);
    expect(nextRecommendationIndex(3, -1, () => 0.5)).toBe(1);
    for (const random of [0, 0.34, 0.67, 0.99]) {
      for (let current = 0; current < 3; current++) {
        const next = nextRecommendationIndex(3, current, () => random);
        expect(next).not.toBe(current);
        expect(next).toBeGreaterThanOrEqual(0);
        expect(next).toBeLessThan(3);
      }
    }
  });
});
