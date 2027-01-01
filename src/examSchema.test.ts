import { describe, expect, it } from "vitest";
import {
  EXAM_GENERATION_RULES,
  canonicalQuestionMarks,
  canonicalizeExamPaper,
  evaluateBlueprint,
  examPaperTranscript,
  isDrawingPrompt,
  isExamQuestionKind,
  isExamType,
  isTestMode,
  parseExamPaper,
  parseExamScore,
  parsePartialExamPaper,
  questionCountForExam,
  resolvedMcqCorrectIndex,
  resolveLabelsRequired,
  rubricFor,
} from "./examSchema";
import type { ExamPaper, QuestionKind } from "./examSchema";

const sectionFor = (kind: QuestionKind) => kind === "mcq" || kind === "truefalse" || kind === "objective" ? "objective" : kind === "drawing" ? "practical" : "theory";

function question(kind: QuestionKind, n: number, marks: number, extra: Record<string, unknown> = {}) {
  return {
    kind,
    section: sectionFor(kind),
    prompt: `Question ${n}?`,
    page: 2,
    source: `Phrase ${n}`,
    marks,
    explanation: `Why answer ${n} is right`,
    ...(kind === "mcq" ? { options: [`Alpha ${n}`, `Beta ${n}`, `Gamma ${n}`, `Delta ${n}`], correctIndex: 0 } : {}),
    ...(kind === "truefalse" ? { correctBoolean: true } : {}),
    ...(kind === "objective" ? { answer: `Answer ${n}` } : {}),
    ...(kind === "theory" ? { criteria: ["Knowledge", "Expression"] } : {}),
    ...(kind === "essay" ? { criteria: ["Content", "Organisation"] } : {}),
    ...(kind === "drawing" ? { rubricId: "drawing-biology", imageAnswer: true } : {}),
    ...extra,
  };
}

function paper(questions: unknown[], extra: Record<string, unknown> = {}) {
  return {
    mode: "quiz",
    examType: "standard",
    blueprint: { objective: questions.length, theory: 0, practical: 0 },
    questions,
    totalMarks: questions.reduce((sum: number, item) => sum + Number((item as { marks: number }).marks), 0),
    ...extra,
  };
}

const objectives = (count: number) => Array.from({ length: count }, (_, index) => question("objective", index + 1, 1));
const expectedQuiz = { mode: "quiz" as const, examType: "standard" as const };
const expectedStandard = { mode: "exam" as const, examType: "standard" as const };
const expectedBasic = { mode: "exam" as const, examType: "basic" as const };

function parseValid(raw: unknown, expected: { mode: "quiz" | "exam"; examType: "basic" | "standard"; count?: number; pageCount?: number }): ExamPaper {
  const result = parseExamPaper(raw, expected);
  if (!result.ok) throw new Error(result.error);
  return result.paper;
}

describe("exam schema guards and count rules", () => {
  it("recognises the contract literals", () => {
    expect(isTestMode("exam")).toBe(true);
    expect(isTestMode("practice")).toBe(false);
    expect(isExamType("basic")).toBe(true);
    expect(isExamType("entrance")).toBe(false);
    for (const kind of ["mcq", "truefalse", "objective", "theory", "essay", "drawing"]) expect(isExamQuestionKind(kind)).toBe(true);
    expect(isExamQuestionKind("flashcard")).toBe(false);
  });

  it("clamps counts by mode and caps the question list at the limit", () => {
    expect(questionCountForExam("quiz", 0)).toBe(1);
    expect(questionCountForExam("quiz", 99)).toBe(30);
    expect(questionCountForExam("exam", 4)).toBe(4);
    expect(questionCountForExam("exam", 1)).toBe(2);
    expect(questionCountForExam("exam", Number.NaN)).toBe(5);
    expect(parseValid(paper(objectives(15), { mode: "exam", examType: "basic", blueprint: undefined, totalMarks: undefined }), { ...expectedBasic, count: 99 }).questions).toHaveLength(15);
    expect(parseValid(paper(objectives(5), { mode: "exam", examType: "basic", blueprint: undefined, totalMarks: undefined }), { ...expectedBasic, count: 2 }).questions).toHaveLength(5);
    expect(parseValid(paper(objectives(3), { blueprint: undefined, totalMarks: undefined }), { ...expectedQuiz, count: 3 }).questions).toHaveLength(3);
    expect(parseValid(paper(objectives(2), { blueprint: undefined, totalMarks: undefined }), { ...expectedQuiz, count: 3 }).questions).toHaveLength(2);
    expect(parseValid(paper(objectives(4), { blueprint: undefined, totalMarks: undefined }), { ...expectedQuiz, count: 3 }).questions).toHaveLength(3);
  });
});

describe("parseExamPaper", () => {
  it("parses every question kind and assigns ids and review notes", () => {
    const parsed = parseValid(paper([
      question("mcq", 1, 1), question("truefalse", 2, 1), question("objective", 3, 1),
    ]), { ...expectedQuiz, count: 3 });
    expect(parsed.questions.map(item => item.id)).toEqual(["question-1", "question-2", "question-3"]);
    expect(parsed.questions[0].options).toHaveLength(4);
    expect(parsed.questions[0].correctIndex).toBe(0);
    expect(parsed.questions[1].correctBoolean).toBe(true);
    expect(parsed.questions[2].answer).toBe("Answer 3");
    expect(parsed.blueprint).toEqual({ objective: 3, theory: 0, practical: 0 });
    expect(parsed.totalMarks).toBe(3);
    expect(parsed.reviewNotes).toEqual([]);
    expect(parsed.id).toMatch(/^paper-/);

    const standard = parseValid(paper([
      question("mcq", 1, 1), question("essay", 2, 50), question("drawing", 3, 20),
    ], { mode: "exam", examType: "standard", blueprint: { objective: 1, theory: 1, practical: 1 } }), expectedStandard);
    expect(standard.questions[1].rubricId).toBe("coem");
    expect(standard.questions[2].rubricId).toBe("drawing-biology");
    expect(standard.questions[2].imageAnswer).toBe(true);
    expect(standard.blueprint).toEqual({ objective: 1, theory: 1, practical: 1 });

    const theory = parseValid(paper([
      question("mcq", 1, 1), question("theory", 2, 10),
    ], { mode: "exam", examType: "standard", blueprint: { objective: 1, theory: 1, practical: 0 } }), expectedStandard);
    expect(theory.questions[1].rubricId).toBe("theory-short");
  });

  it("repairs a missing comma before an answer key", () => {
    const malformed = JSON.stringify(paper([question("mcq", 1, 1)]))
      .replace('],"correctIndex"', ']"correctIndex"');
    expect(parseValid(malformed, expectedQuiz).questions[0].correctIndex).toBe(0);
  });

  it("accepts fenced and plain JSON and ignores model ids", () => {
    const raw = paper(objectives(2));
    const fenced = `Here:\n\`\`\`json\n${JSON.stringify(raw)}\n\`\`\`\nDone.`;
    expect(parseValid(fenced, { ...expectedQuiz, count: 2 }).questions.map(item => item.prompt)).toEqual(["Question 1?", "Question 2?"]);
    const dirty = { ...raw, reviewNotes: ["model note"], questions: [{ ...(raw.questions[0] as Record<string, unknown>), id: "model-id", extra: true }, raw.questions[1]] };
    const clean = parseValid(`Sure! ${JSON.stringify(dirty)} Thanks.`, { ...expectedQuiz, count: 2 });
    expect(clean.questions[0].id).toBe("question-1");
    expect("extra" in clean.questions[0]).toBe(false);
    expect(clean.reviewNotes).toEqual([]);
    expect(parseExamPaper("no JSON", expectedQuiz)).toMatchObject({ ok: false, error: expect.stringMatching(/JSON object/) });
  });

  it("still rejects malformed question kinds, pages, keys and rubrics", () => {
    const invalid = [
      [paper([{ ...question("objective", 1, 1), kind: "flashcard" }]), expectedQuiz, /question kind/],
      [paper([{ ...question("objective", 1, 1), section: "theory" }]), expectedQuiz, /section/],
      [paper([{ ...question("objective", 1, 1), page: "many" }]), expectedQuiz, /page number/],
      [paper([{ ...question("mcq", 1, 1), options: ["One"] }]), expectedQuiz, /2–6 options/],
      [paper([{ ...question("mcq", 1, 1), options: ["One", "Two", "Three", "Four", "Five", "Six", "Seven"] }]), expectedQuiz, /2–6 options/],
      [paper([{ ...question("mcq", 1, 1), options: ["One", "One", "Three", "Four"] }]), expectedQuiz, /repeats an option/],
      [paper([{ ...question("mcq", 1, 1), correctIndex: 9 }]), expectedQuiz, /correctIndex/],
      [paper([{ ...question("truefalse", 1, 1), correctBoolean: undefined }]), expectedQuiz, /boolean key/],
      [paper([{ ...question("objective", 1, 1), answer: "", explanation: undefined }]), expectedQuiz, /no answer/],
      [paper([{ ...question("theory", 1, 10), criteria: [] }], { mode: "exam", examType: "standard" }), expectedStandard, /criteria list/],
      [paper([{ ...question("drawing", 1, 20), rubricId: "coem" }], { mode: "exam", examType: "standard" }), expectedStandard, /drawing rubric/],
      [paper([{ ...question("drawing", 1, 20), imageAnswer: false }], { mode: "exam", examType: "standard" }), expectedStandard, /image answer/],
      [paper([{ ...question("drawing", 1, 20), labelsRequired: "yes" }], { mode: "exam", examType: "standard" }), expectedStandard, /labelsRequired/],
    ] as const;
    for (const [raw, expected, pattern] of invalid) {
      expect(parseExamPaper(raw, expected)).toMatchObject({ ok: false, error: expect.stringMatching(pattern) });
    }
  });

  it("tells the model that drawing tasks cannot be multiple choice", () => {
    expect(EXAM_GENERATION_RULES).toMatch(/draw|sketch|construct/i);
    expect(EXAM_GENERATION_RULES).toMatch(/not .*mcq|never .*mcq/i);
    expect(EXAM_GENERATION_RULES).toMatch(/labelsRequired/);
    expect(EXAM_GENERATION_RULES).toMatch(/parts|components/i);
  });

  it("recognises drawing tasks without treating diagram-identification questions as drawings", () => {
    expect(isDrawingPrompt("Draw a logic diagram of a 4-bit ring counter using D flip-flops.")).toBe(true);
    expect(isDrawingPrompt("Sketch the arrangement of the parts on page 4.")).toBe(true);
    expect(isDrawingPrompt("Which diagram shows a 4-bit ring counter?")).toBe(false);
  });

  it("converts a drawing task mislabelled as MCQ into an image-answer drawing item", () => {
    const raw = paper([
      question("objective", 1, 1),
      question("theory", 2, 10),
      question("mcq", 3, 20, {
        prompt: "Draw a logic diagram of a 4-bit ring counter using D flip-flops.",
      }),
    ], { examType: "standard", mode: "exam" });
    const parsed = parseExamPaper(raw, expectedStandard);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.paper.questions[2]).toMatchObject({
      kind: "drawing",
      section: "practical",
      rubricId: "drawing-general",
      imageAnswer: true,
    });
    expect(parsed.paper.questions[2].options).toBeUndefined();
    expect(parsed.paper.questions[2].correctIndex).toBeUndefined();
    expect(parsed.paper.reviewNotes.join(" ")).toMatch(/drawing/i);
  });

  it("rejects a drawing task mislabelled as MCQ when the paper cannot include drawings", () => {
    const raw = paper([question("mcq", 1, 1, {
      prompt: "Draw a logic diagram of a 4-bit ring counter using D flip-flops.",
    })]);
    expect(parseExamPaper(raw, expectedQuiz)).toMatchObject({ ok: false, error: expect.stringMatching(/drawing/i) });
  });

  it("derives an objective answer from the explanation when the model omits it", () => {
    const parsed = parseValid(paper([{
      ...question("objective", 1, 1), answer: undefined, explanation: "The field deflects charged particles from the sun.",
    }]), expectedQuiz);
    expect(parsed.questions[0].answer).toBe("The field deflects charged particles from the sun.");
  });

  it("clamps impossible page numbers into the document range", () => {
    const parsed = parseValid(paper([question("objective", 1, 1, { page: 99 })]), { ...expectedQuiz, pageCount: 3 });
    expect(parsed.questions[0].page).toBe(3);
  });

  it("fails an MCQ whose explanation states a different key than correctIndex", () => {
    expect(parseExamPaper(paper([question("mcq", 1, 1, {
      prompt: "A binary number system uses ____ as its base.",
      options: ["10", "8", "2", "4"],
      correctIndex: 3,
      source: "The binary number system uses base 2.",
      explanation: "The binary number system uses base 2.",
    })]), expectedQuiz)).toMatchObject({ ok: false, error: expect.stringMatching(/explanation.*option|option.*explanation/i) });
  });

  it("reconciles a contradictory correctAnswer to the option the source or explanation supports", () => {
    const parsed = parseValid(paper([question("mcq", 1, 1, {
      options: ["10", "8", "2", "4"],
      correctIndex: 3,
      correctAnswer: "2",
      source: "The binary number system uses base 2.",
      explanation: "The binary number system uses base 2.",
    })]), expectedQuiz);
    expect(parsed.questions[0].correctIndex).toBe(2);
    expect(parsed.reviewNotes.join(" ")).toMatch(/correctAnswer|key/i);
  });

  it("keeps a source-supported correctIndex even when correctAnswer disagrees", () => {
    const parsed = parseValid(paper([question("mcq", 1, 1, {
      options: ["10", "8", "2", "4"],
      correctIndex: 2,
      correctAnswer: "4",
      source: "The binary number system uses base 2.",
      explanation: "The binary number system uses base 2.",
    })]), expectedQuiz);
    expect(parsed.questions[0].correctIndex).toBe(2);
    expect(parsed.reviewNotes.join(" ")).toMatch(/correctAnswer/i);
  });

  it("allows an explanation to mention the key or negate another option", () => {
    const parsed = parseValid(paper([question("mcq", 1, 1, {
      options: ["2", "4"],
      correctIndex: 0,
      source: "The binary number system uses base 2.",
      explanation: "Use base 2, not 4.",
    })]), expectedQuiz);
    expect(parsed.questions[0].correctIndex).toBe(0);
    expect(parsed.reviewNotes).toEqual([]);
  });

  it("rejects a correctAnswer that does not map to exactly one option", () => {
    expect(parseExamPaper(paper([question("mcq", 1, 1, {
      options: ["2", "4"],
      correctIndex: 0,
      correctAnswer: "2 or 4",
    })]), expectedQuiz)).toMatchObject({ ok: false, error: expect.stringMatching(/correctAnswer/i) });
  });

  it("keeps legacy saved-paper key resolution separate from strict parsing", () => {
    expect(resolvedMcqCorrectIndex({
      options: ["10", "8", "2", "4"],
      correctIndex: 3,
      source: "The binary number system uses base 2.",
      explanation: "The binary number system uses base 2.",
    })).toBe(2);
  });

  it("derives theory criteria when the model omits them", () => {
    const parsed = parseValid(paper([
      question("objective", 1, 1),
      { ...question("theory", 2, 10), criteria: undefined },
    ], { mode: "exam" }), expectedStandard);
    expect(parsed.questions[1].kind).toBe("theory");
    expect(parsed.questions[1].criteria?.length).toBeGreaterThan(0);
  });

  it("accepts explicit true/false keys in boolean, string, answer and correctIndex forms", () => {
    const forms: [Record<string, unknown>, boolean][] = [
      [{ correctBoolean: true }, true],
      [{ correctBoolean: false }, false],
      [{ correctBoolean: "true" }, true],
      [{ correctBoolean: " False " }, false],
      [{ answer: "TRUE" }, true],
      [{ answer: "false" }, false],
      [{ correctIndex: 0 }, true],
      [{ correctIndex: 1 }, false],
      [{ correctIndex: "1" }, false],
    ];
    for (const [extra, expected] of forms) {
      const parsed = parseValid(paper([question("truefalse", 1, 1, { correctBoolean: undefined, ...extra })]), expectedQuiz);
      expect(parsed.questions[0].correctBoolean).toBe(expected);
    }
  });

  it("never infers a true/false key from prose or accepts a key that is not provable", () => {
    const keyless = [
      { correctBoolean: undefined },
      { correctBoolean: "yes" },
      { correctBoolean: 1 },
      { answer: "This statement is true because cells are small." },
      { correctIndex: 2 },
      { correctIndex: -1 },
      { correctBoolean: undefined, prompt: "True or false: cells are small?", explanation: "This is true because cells are small." },
    ];
    for (const extra of keyless) {
      expect(parseExamPaper(paper([question("truefalse", 1, 1, { correctBoolean: undefined, ...extra })]), expectedQuiz))
        .toMatchObject({ ok: false, error: expect.stringMatching(/boolean key/) });
    }
    expect(parseValid(paper([question("truefalse", 1, 1, { correctBoolean: true, answer: "false", correctIndex: 1 })]), expectedQuiz)
      .questions[0].correctBoolean).toBe(true);
  });

  it("fails a new paper with a missing source instead of falling back to the prompt", () => {
    expect(parseExamPaper(paper([{
      ...question("objective", 1, 1), source: "",
    }]), expectedQuiz)).toMatchObject({ ok: false, error: expect.stringMatching(/no source/i) });
    expect(parseExamPaper(paper([{
      ...question("objective", 1, 1), source: undefined,
    }]), expectedQuiz)).toMatchObject({ ok: false, error: expect.stringMatching(/no source/i) });
  });

  it("tolerates realistic model output and records review notes instead of failing", () => {
    const loose = parseValid(paper([{
      ...question("objective", 1, 1), page: "2", marks: 0,
      source: "The cell divides into two.", explanation: "", answer: "Mitosis",
    }]), { ...expectedQuiz, pageCount: 2 });
    expect(loose.questions[0].page).toBe(2);
    expect(loose.questions[0].marks).toBe(1);
    expect(loose.questions[0].source).toBe("The cell divides into two.");
    expect(loose.questions[0].explanation).toBe("Mitosis");

    const defined = parseValid(paper([{
      ...question("objective", 1, 1), source: "The cell divides into two.", explanation: undefined, definition: "A definition from the page",
    }]), expectedQuiz);
    expect(defined.questions[0].source).toBe("The cell divides into two.");
    expect(defined.questions[0].explanation).toBe("Answer 1");

    const mcq = parseValid(paper([{
      ...question("mcq", 1, 1), options: ["Cell", "Cell wall", "Nucleus", "Root", "Stem", "Leaf"],
      correctIndex: "2", bloom: "IMAGINE",
    }]), expectedQuiz);
    expect(mcq.questions[0].options).toHaveLength(6);
    expect(mcq.questions[0].correctIndex).toBe(2);
    expect(mcq.questions[0].bloom).toBeUndefined();

    const warned = parseValid(paper([
      question("objective", 1, 1),
      { ...question("objective", 2, 1), prompt: "Question 1?", answer: "Answer 1" },
      { ...question("mcq", 3, 1), options: ["One", "Two", "All of the above"] },
    ]), expectedQuiz);
    expect(warned.reviewNotes.some(note => /repeats an earlier prompt/.test(note))).toBe(true);
    expect(warned.reviewNotes.some(note => /repeats an earlier answer/.test(note))).toBe(true);
    expect(warned.reviewNotes.some(note => /banned option phrase/.test(note))).toBe(true);

    expect(parseValid(paper(objectives(3), { totalMarks: 99 }), expectedQuiz).totalMarks).toBe(3);
    expect(parseValid(paper(objectives(2), { mode: "exam", examType: "basic" }), expectedBasic).questions).toHaveLength(2);
  });

  it("enforces blueprint and mode rules", () => {
    expect(parseExamPaper(paper([question("mcq", 1, 1), question("essay", 2, 50)], { mode: "quiz" }), expectedQuiz)).toMatchObject({ ok: false, error: expect.stringMatching(/cannot include essay/) });
    expect(parseExamPaper(paper(objectives(5), { mode: "exam" }), expectedStandard)).toMatchObject({ ok: false, error: expect.stringMatching(/blend objective and theory/) });
    const misdeclared = parseValid(paper(objectives(3), { blueprint: { objective: 2, theory: 0, practical: 0 } }), expectedQuiz);
    expect(misdeclared.blueprint).toEqual({ objective: 3, theory: 0, practical: 0 });
    expect(misdeclared.reviewNotes.some(note => /blueprint/i.test(note))).toBe(true);
    expect(parseValid(paper(objectives(3), { totalMarks: 2 }), expectedQuiz).totalMarks).toBe(3);
    expect(parseValid(paper(objectives(2), { mode: "exam", examType: "basic" }), expectedBasic).questions).toHaveLength(2);
    expect(parseExamPaper(paper(objectives(2)), expectedStandard)).toMatchObject({ ok: false, error: expect.stringMatching(/Expected exam mode/) });
    expect(evaluateBlueprint({ mode: "exam", examType: "basic", questions: objectives(16) as never }).ok).toBe(false);
    expect(evaluateBlueprint({ mode: "quiz", examType: "standard", questions: [] as never })).toMatchObject({ ok: false });
  });

  it("derives section counts from the questions whether or not a blueprint is supplied", () => {
    const missing = parseValid(paper([question("mcq", 1, 1), question("theory", 2, 10)], {
      mode: "exam", examType: "standard", blueprint: undefined, totalMarks: undefined,
    }), expectedStandard);
    expect(missing.blueprint).toEqual({ objective: 1, theory: 1, practical: 0 });
    expect(missing.totalMarks).toBe(11);

    const wrong = parseValid(paper(objectives(3), { blueprint: { objective: 1, theory: 1, practical: 1 } }), expectedQuiz);
    expect(wrong.blueprint).toEqual({ objective: 3, theory: 0, practical: 0 });
    expect(wrong.reviewNotes.some(note => /blueprint/i.test(note))).toBe(true);

    const unreadable = parseValid(paper(objectives(2), { blueprint: "not an object" }), expectedQuiz);
    expect(unreadable.blueprint).toEqual({ objective: 2, theory: 0, practical: 0 });
    expect(unreadable.reviewNotes.some(note => /blueprint/i.test(note))).toBe(true);

    const matching = parseValid(paper(objectives(2)), expectedQuiz);
    expect(matching.reviewNotes).toEqual([]);
  });

  it("caps long text fields", () => {
    const parsed = parseValid(paper([{ ...question("objective", 1, 1), prompt: "word ".repeat(500), explanation: "detail ".repeat(500) }]), expectedQuiz);
    expect(parsed.questions[0].prompt.length).toBeLessThanOrEqual(900);
    expect(parsed.questions[0].explanation.length).toBeLessThanOrEqual(1200);
  });

  it("uses canonical marks for every question kind regardless of model marks", () => {
    const parsed = parseValid(paper([
      question("mcq", 1, 7), question("truefalse", 2, 9), question("objective", 3, 5),
      question("theory", 4, 3), question("essay", 5, 12),
      question("drawing", 6, 4, { labelsRequired: true }),
    ], {
      mode: "exam", examType: "standard",
      blueprint: { objective: 3, theory: 2, practical: 1 },
      totalMarks: undefined,
    }), expectedStandard);
    expect(parsed.questions.map(item => item.marks)).toEqual([1, 1, 1, 10, 50, 20]);
    expect(parsed.questions.map(item => item.rubricId)).toEqual([
      undefined, undefined, undefined, "theory-short", "coem", "drawing-biology",
    ]);
    expect(parsed.totalMarks).toBe(83);
    expect(parsed.blueprint).toEqual({ objective: 3, theory: 2, practical: 1 });
  });

  it("derives drawing labelsRequired from the visible prompt when the field is missing", () => {
    const parsed = parseValid(paper([
      question("mcq", 1, 1), question("theory", 2, 10),
      question("drawing", 3, 4, { rubricId: "drawing-biology", labelsRequired: undefined, prompt: "Draw and label a nephron." }),
      question("drawing", 4, 4, { rubricId: "drawing-biology", labelsRequired: undefined, prompt: "Draw a nephron.", explanation: "A drawing of the nephron." }),
      question("drawing", 5, 4, { rubricId: "drawing-general", labelsRequired: undefined, prompt: "Sketch the apparatus." }),
      question("drawing", 6, 4, { rubricId: "drawing-technical", labelsRequired: undefined, prompt: "Construct the orthographic view." }),
      question("drawing", 7, 4, { rubricId: "drawing-biology", labelsRequired: false, prompt: "Draw and label a nephron." }),
      question("drawing", 8, 4, { rubricId: "drawing-general", labelsRequired: undefined, prompt: "Draw a labelled diagram of the cell." }),
    ], { mode: "exam", examType: "standard", blueprint: { objective: 1, theory: 1, practical: 6 }, totalMarks: undefined }), expectedStandard);
    expect(parsed.questions[2]).toMatchObject({ labelsRequired: true, marks: 20 });
    expect(parsed.questions[3]).toMatchObject({ labelsRequired: false, marks: 15 });
    expect(parsed.questions[4]).toMatchObject({ labelsRequired: false, marks: 16 });
    expect(parsed.questions[5]).toMatchObject({ labelsRequired: false, marks: 20 });
    expect(parsed.questions[6]).toMatchObject({ labelsRequired: false, marks: 15 });
    expect(parsed.questions[7]).toMatchObject({ labelsRequired: true, marks: 20 });
    expect(parsed.totalMarks).toBe(1 + 10 + 20 + 15 + 16 + 20 + 15 + 20);
  });

  it("canonicalizes the rubric of theory and essay questions", () => {
    const parsed = parseValid(paper([
      question("objective", 1, 1), question("theory", 2, 50, { rubricId: "coem" }), question("essay", 3, 10, { rubricId: "theory-short" }),
    ], { mode: "exam", examType: "standard", blueprint: { objective: 1, theory: 2, practical: 0 }, totalMarks: undefined }), expectedStandard);
    expect(parsed.questions[1]).toMatchObject({ rubricId: "theory-short", marks: 10 });
    expect(parsed.questions[2]).toMatchObject({ rubricId: "coem", marks: 50 });
  });

  it("exposes the label requirement and canonical marks helpers", () => {
    expect(resolveLabelsRequired({ prompt: "Draw and label the heart.", labelsRequired: undefined })).toBe(true);
    expect(resolveLabelsRequired({ prompt: "Draw the heart.", labelsRequired: undefined })).toBe(false);
    expect(resolveLabelsRequired({ prompt: "Draw the heart.", labelsRequired: true })).toBe(true);
    expect(resolveLabelsRequired({ prompt: "Draw and label the heart.", labelsRequired: false })).toBe(false);
    expect(canonicalQuestionMarks({ kind: "objective", prompt: "Q?" })).toBe(1);
    expect(canonicalQuestionMarks({ kind: "theory", prompt: "Q?" })).toBe(10);
    expect(canonicalQuestionMarks({ kind: "essay", prompt: "Q?" })).toBe(50);
    expect(canonicalQuestionMarks({ kind: "drawing", prompt: "Draw the heart.", rubricId: "drawing-biology" })).toBe(15);
    expect(canonicalQuestionMarks({ kind: "drawing", prompt: "Draw and label the heart.", rubricId: "drawing-biology" })).toBe(20);
  });

  it("normalizes legacy saved papers in memory without touching the stored paper", () => {
    const legacy: ExamPaper = {
      id: "legacy-paper", mode: "exam", examType: "standard", title: "Legacy", instructions: "",
      questions: [
        { ...(question("objective", 1, 1) as ExamPaper["questions"][number]), id: "q1" },
        { ...(question("theory", 2, 4) as ExamPaper["questions"][number]), id: "q2", rubricId: undefined },
        { ...(question("essay", 3, 12) as ExamPaper["questions"][number]), id: "q3", rubricId: "coem" },
        { ...(question("drawing", 4, 20, { rubricId: "drawing-biology", labelsRequired: undefined, prompt: "Draw a nephron." }) as ExamPaper["questions"][number]), id: "q4", labelsRequired: undefined },
      ],
      totalMarks: 37, blueprint: { objective: 1, theory: 2, practical: 1 },
      generatedAt: 1, model: "old-model", reviewNotes: [],
    };
    const normalized = canonicalizeExamPaper(legacy);
    expect(normalized).not.toBe(legacy);
    expect(normalized.questions.map(item => item.marks)).toEqual([1, 10, 50, 15]);
    expect(normalized.questions[1].rubricId).toBe("theory-short");
    expect(normalized.questions[3]).toMatchObject({ labelsRequired: false, marks: 15 });
    expect(normalized.totalMarks).toBe(76);
    expect(normalized.blueprint).toEqual({ objective: 1, theory: 2, practical: 1 });
    expect(legacy.totalMarks).toBe(37);
    expect(legacy.questions[1].marks).toBe(4);
    expect(legacy.questions[3].labelsRequired).toBeUndefined();
  });
});

describe("rubrics and marking", () => {
  it("exposes COEM, theory and drawing criteria with weights", () => {
    const coem = rubricFor("coem");
    expect(coem.criteria.map(criterion => [criterion.label, criterion.max])).toEqual([
      ["Content", 10], ["Organisation", 10], ["Expression", 20], ["Mechanical Accuracy", 10],
    ]);
    expect(coem.total).toBe(50);
    expect(coem.criteria[1].subchecks?.[0].label).toBe("Adherence to instructions");
    expect(rubricFor("theory-short").total).toBe(10);
    for (const id of ["drawing-biology", "drawing-technical", "drawing-general"] as const) expect(rubricFor(id).total).toBe(20);
    expect(rubricFor("drawing-biology", false).criteria.map(criterion => criterion.id))
      .toEqual(["bio-resemblance", "bio-lines", "bio-title-scale", "bio-presentation"]);
    expect(rubricFor("drawing-biology", false).total).toBe(15);
    expect(Object.keys(rubricFor("drawing-biology", false).weights)).not.toContain("bio-labels");
    expect(rubricFor("drawing-general", false).criteria.map(criterion => criterion.id))
      .toEqual(["general-resemblance", "general-clarity", "general-title-scale", "general-overall"]);
    expect(rubricFor("drawing-general", false).total).toBe(16);
    expect(rubricFor("drawing-technical", false).criteria.map(criterion => criterion.id))
      .toEqual(["tech-accuracy", "tech-linework", "tech-dimensions", "tech-conventions", "tech-presentation"]);
    expect(rubricFor("drawing-technical", false).total).toBe(20);
    expect(() => rubricFor("unknown" as never)).toThrow(/Unknown rubric/);
  });

  it("parses rubric scores with criterion marks, evidence, confidence and review flag", () => {
    const result = parseExamScore({
      questionId: "question-2", rubricId: "coem",
      criteria: [
        { id: "coem-content", marks: 8, max: 10, evidence: "Accurate definition" },
        { id: "coem-organisation", marks: 8, max: 10, evidence: "Clear paragraphs" },
        { id: "coem-expression", marks: 18, max: 20, evidence: "Precise words" },
        { id: "coem-mechanical-accuracy", marks: 8, max: 10, evidence: "Few slips" },
      ],
      total: 42, confidence: "medium", needsReview: false, note: "Develop the conclusion.",
    }, { questionId: "question-2", rubricId: "coem" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.score.criterionScores).toHaveLength(4);
    expect(result.score.criterionScores[0].label).toBe("Content");
    expect(result.score.total).toBe(42);
    expect(result.score.max).toBe(50);
    expect(result.score.confidence).toBe("medium");
    expect(result.score.needsReview).toBe(false);
    expect(result.score.note).toMatch(/conclusion/);

    const weak = parseExamScore({
      criteria: [
        { id: "bio-resemblance", marks: 4, max: 5, evidence: "Shape matches" },
        { id: "bio-lines", marks: 2, max: 4, evidence: "" },
        { id: "bio-labels", marks: 4, max: 5, evidence: "Labels touch the structure" },
        { id: "bio-title-scale", marks: 2, max: 3, evidence: "Title present" },
        { id: "bio-presentation", marks: 2, max: 3, evidence: "Neat layout" },
      ],
      confidence: "high", needsReview: false,
    }, { questionId: "question-3", rubricId: "drawing-biology" });
    expect(weak.ok).toBe(true);
    if (weak.ok) {
      expect(weak.score.needsReview).toBe(true);
      expect(weak.score.max).toBe(20);
    }
  });

  it("requires every rubric criterion and treats reference maxima as authoritative", () => {
    const expected = { questionId: "q", rubricId: "coem" as const };
    const complete = [
      { id: "coem-content", marks: 8, max: 10, evidence: "Accurate" },
      { id: "coem-organisation", marks: 8, max: 10, evidence: "Ordered" },
      { id: "coem-expression", marks: 18, max: 20, evidence: "Precise" },
      { id: "coem-mechanical-accuracy", marks: 8, max: 10, evidence: "Clean" },
    ];
    expect(parseExamScore({ criteria: complete.slice(0, 3) }, expected))
      .toMatchObject({ ok: false, error: expect.stringMatching(/Missing criterion scores/) });
    expect(parseExamScore({ criteria: complete.map((item, index) => index === 0 ? { ...item, max: 20 } : item) }, expected))
      .toMatchObject({ ok: false, error: expect.stringMatching(/incorrect maximum/) });
    expect(parseExamScore({ criteria: complete.map(item => ({ ...item, max: undefined })) }, expected).ok).toBe(true);
  });

  it("rejects malformed scores", () => {
    const expected = { questionId: "q", rubricId: "coem" as const };
    const bad = [
      [{ questionId: "other", criteria: [{ id: "content", marks: 5, max: 10 }] }, expected, /different question/],
      [{ questionId: "q", rubricId: "theory-short", criteria: [{ id: "content", marks: 5, max: 10 }] }, expected, /different rubric/],
      [{ questionId: "q", criteria: [] }, expected, /No criterion scores/],
      [{ questionId: "q", criteria: [{ id: "content", marks: 11, max: 10 }] }, expected, /invalid marks/],
      [{ questionId: "q", criteria: [{ id: "content", marks: 5, max: 10 }], total: 9 }, expected, /total does not match/],
    ] as const;
    for (const [raw, target, pattern] of bad) expect(parseExamScore(raw, target)).toMatchObject({ ok: false, error: expect.stringMatching(pattern) });
  });

  it("validates drawing scores against only the applicable criteria and returns their maximum", () => {
    const expected = { questionId: "q", rubricId: "drawing-biology" as const, labelsRequired: false };
    const applicable = [
      { id: "bio-resemblance", marks: 5, max: 5, evidence: "Shape is accurate" },
      { id: "bio-lines", marks: 4, max: 4, evidence: "Clean lines" },
      { id: "bio-title-scale", marks: 3, max: 3, evidence: "Title and scale present" },
      { id: "bio-presentation", marks: 3, max: 3, evidence: "Tidy and annotated" },
    ];
    const valid = parseExamScore({ criteria: applicable, total: 15 }, expected);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.score.criterionScores.map(criterion => criterion.id))
        .toEqual(["bio-resemblance", "bio-lines", "bio-title-scale", "bio-presentation"]);
      expect(valid.score.total).toBe(15);
      expect(valid.score.max).toBe(15);
    }
    expect(parseExamScore({
      criteria: [...applicable, { id: "bio-labels", marks: 5, max: 5, evidence: "Labels present" }],
    }, expected)).toMatchObject({ ok: false, error: expect.stringMatching(/does not apply|not applicable/i) });
    expect(parseExamScore({ criteria: applicable.slice(0, 3) }, expected))
      .toMatchObject({ ok: false, error: expect.stringMatching(/Missing criterion scores: bio-presentation/) });
    expect(parseExamScore({
      criteria: [...applicable.slice(0, 2), { ...applicable[2], max: 5 }],
    }, expected)).toMatchObject({ ok: false, error: expect.stringMatching(/incorrect maximum/) });

    const withLabels = { ...expected, labelsRequired: true };
    expect(parseExamScore({ criteria: applicable }, withLabels))
      .toMatchObject({ ok: false, error: expect.stringMatching(/Missing criterion scores: bio-labels/) });
    const labeled = parseExamScore({
      criteria: [...applicable, { id: "bio-labels", marks: 4, max: 5, evidence: "Labels touch the structure" }],
      total: 19,
    }, withLabels);
    expect(labeled.ok).toBe(true);
    if (labeled.ok) {
      expect(labeled.score.max).toBe(20);
      expect(labeled.score.total).toBe(19);
    }

    const general = parseExamScore({
      criteria: [
        { id: "general-resemblance", marks: 4, max: 5, evidence: "Matches" },
        { id: "general-clarity", marks: 4, max: 5, evidence: "Clear" },
        { id: "general-title-scale", marks: 2, max: 2, evidence: "Titled" },
        { id: "general-overall", marks: 3, max: 4, evidence: "Complete" },
      ],
    }, { questionId: "g", rubricId: "drawing-general", labelsRequired: false });
    expect(general.ok).toBe(true);
    if (general.ok) expect(general.score.max).toBe(16);
  });
});

describe("exam hints", () => {
  it("keeps a model-written clue separate from the source extract", () => {
    const parsed = parseValid(paper([question("mcq", 1, 1, { hint: "Look at the first term on page 2." })]), { ...expectedQuiz, pageCount: 3 });
    expect(parsed.questions[0].hint).toBe("Look at the first term on page 2.");
    expect(parsed.questions[0].source).toBe("Phrase 1");
  });
});

describe("parsePartialExamPaper", () => {
  it("returns completed questions while the model is still streaming more", () => {
    const raw = `{"kind":"exam","mode":"quiz","examType":"standard","title":"Streamed paper","questions":[`
      + `${JSON.stringify(question("mcq", 1, 1))},`
      + `${JSON.stringify(question("objective", 2, 1))},`
      + `{"kind":"objective","prompt":"Half-written`;
    const partial = parsePartialExamPaper(raw, { mode: "quiz", examType: "standard", count: 5, pageCount: 3 });
    expect(partial).toMatchObject({ id: "paper-streaming", title: "Streamed paper", mode: "quiz" });
    expect(partial?.questions.map(item => item.id)).toEqual(["question-1", "question-2"]);
    expect(partial?.totalMarks).toBe(2);
  });

  it("keeps a streamed question whose correctAnswer reconciles a wrong correctIndex", () => {
    const raw = `{"kind":"exam","mode":"quiz","examType":"standard","title":"Streamed paper","questions":[`
      + `${JSON.stringify(question("mcq", 1, 1, {
        options: ["10", "8", "2", "4"],
        correctIndex: 3,
        correctAnswer: "2",
        source: "The binary number system uses base 2.",
        explanation: "The binary number system uses base 2.",
      }))},`
      + `${JSON.stringify(question("objective", 2, 1))},`
      + `${JSON.stringify(question("objective", 3, 1))}]}`;
    const partial = parsePartialExamPaper(raw, { mode: "quiz", examType: "standard", count: 5, pageCount: 3 });
    expect(partial?.questions.map(item => item.id)).toEqual(["question-1", "question-2", "question-3"]);
    expect(partial?.questions[0].correctIndex).toBe(2);
  });

  it("keeps raw-index ids when an earlier question is invalid", () => {
    const raw = `{"kind":"exam","mode":"quiz","examType":"standard","title":"Streamed paper","questions":[`
      + `${JSON.stringify(question("mcq", 1, 1, { source: "" }))},`
      + `${JSON.stringify(question("objective", 2, 1))}`
      + `]}`;
    const partial = parsePartialExamPaper(raw, { mode: "quiz", examType: "standard", count: 5, pageCount: 3 });
    expect(partial?.questions.map(item => item.id)).toEqual(["question-2"]);
    expect(partial?.totalMarks).toBe(1);
  });

  it("uses canonical marks for streamed drawing and written questions", () => {
    const raw = `{"kind":"exam","mode":"exam","examType":"standard","title":"Streamed paper","questions":[`
      + `${JSON.stringify(question("objective", 1, 5))},`
      + `${JSON.stringify(question("theory", 2, 2))},`
      + `${JSON.stringify(question("drawing", 3, 5, { rubricId: "drawing-general", labelsRequired: false }))},`
      + `${JSON.stringify(question("drawing", 4, 5, { rubricId: "drawing-biology", labelsRequired: undefined, prompt: "Draw and label a nephron." }))}`
      + `]}`;
    const partial = parsePartialExamPaper(raw, { mode: "exam", examType: "standard", count: 5, pageCount: 3 });
    expect(partial?.questions.map(item => item.marks)).toEqual([1, 10, 16, 20]);
    expect(partial?.questions[2]).toMatchObject({ labelsRequired: false });
    expect(partial?.questions[3]).toMatchObject({ labelsRequired: true });
    expect(partial?.totalMarks).toBe(47);
  });
});

describe("examPaperTranscript", () => {
  it("gives a compact plain-text review with keys, sources and a hard limit", () => {
    const parsed = parseValid(paper([
      question("mcq", 1, 1), question("essay", 2, 50),
    ], { mode: "exam", examType: "standard", blueprint: { objective: 1, theory: 1, practical: 0 } }), { ...expectedStandard, pageCount: 3 });
    const text = examPaperTranscript(parsed);
    expect(text.startsWith("[Test paper: Standard examination (exam/standard)]")).toBe(true);
    expect(text).toMatch(/1\. \[mcq\/objective, 1 mark\] Question 1\? \.\.\. \(p\. 2\)/);
    expect(text).toMatch(/Key: option 1 — Alpha 1/);
    expect(text).toMatch(/Key: coem/);
    expect(text).toMatch(/Source: Phrase 2 — Why answer 2 is right/);
    expect(text).not.toMatch(/```|<html/);
    expect(examPaperTranscript(parsed, 60)).toHaveLength(60);
    expect(examPaperTranscript(parsed, 60)).toMatch(/truncated/);
    expect(examPaperTranscript(parsed, 0)).toBe("");
  });
});
