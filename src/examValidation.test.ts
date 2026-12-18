import { describe, expect, it } from "vitest";
import {
  containsBoundaryPhrase,
  createExamValidator,
  explicitOptionIndex,
  normalizeExamText,
  optionContradiction,
  positiveOptionIndexes,
  positiveOptionLetterIndexes,
  uniqueOptionIndex,
  validateExamPaper,
  validateExamQuestion,
} from "./examValidation";
import type { ExamPaper, ExamQuestion } from "./examSchema";

const doc = "Digital logic notes. The hexadecimal equivalent of binary 101101101 is 365. It is written 0x16D.";

function mcq(overrides: Partial<ExamQuestion> = {}): ExamQuestion {
  return {
    id: "question-1",
    kind: "mcq",
    section: "objective",
    prompt: "What is binary 101101101 in hexadecimal?",
    page: 1,
    source: "The hexadecimal equivalent of binary 101101101 is 365.",
    marks: 1,
    options: ["365", "273", "270", "267"],
    correctIndex: 0,
    explanation: "365 is stated in the source.",
    ...overrides,
  };
}

function paper(questions: ExamQuestion[]): ExamPaper {
  return {
    id: "paper-test",
    mode: "quiz",
    examType: "standard",
    title: "Test",
    instructions: "",
    questions,
    totalMarks: questions.reduce((sum, question) => sum + question.marks, 0),
    blueprint: { objective: questions.length, theory: 0, practical: 0 },
    generatedAt: 1,
    model: "",
    reviewNotes: [],
  };
}

describe("examValidation text helpers", () => {
  it("normalizes case, Unicode quotes, dashes and whitespace", () => {
    expect(normalizeExamText("  “Don’t — STOP”  ")).toBe("\"don't - stop\"");
  });

  it("matches options with number and letter boundaries and ignores negated mentions", () => {
    expect([...positiveOptionIndexes(["2"], "the value is 267")]).toEqual([]);
    expect([...positiveOptionIndexes(["267"], "the value is 270")]).toEqual([]);
    expect([...positiveOptionIndexes(["365", "267"], "It is 365, not 267.")]).toEqual([0]);
    expect([...positiveOptionIndexes(["365"], "The answer is not 365.")]).toEqual([]);
    expect([...positiveOptionIndexes(["365"], "365 is incorrect.")]).toEqual([]);
    expect([...positiveOptionIndexes(["365", "267"], "365 and 267 are both listed.")]).toEqual([0, 1]);
    expect(uniqueOptionIndex(["365", "267"], "It is 365, not 267.")).toBe(0);
    expect(uniqueOptionIndex(["365", "267"], "It is 365 and 267.")).toBeNull();
    expect([...positiveOptionLetterIndexes("The correct answer is B.", 4)]).toEqual([1]);
    expect([...positiveOptionLetterIndexes("Option B is wrong.", 4)]).toEqual([]);
  });

  it("maps explicit option values by text, letter, or unique mention", () => {
    const options = ["273", "270", "269", "267"];
    expect(explicitOptionIndex(options, "267")).toBe(3);
    expect(explicitOptionIndex(options, "D")).toBe(3);
    expect(explicitOptionIndex(options, "Option D")).toBe(3);
    expect(explicitOptionIndex(options, "D — 267")).toBe(3);
    expect(explicitOptionIndex(options, "D 267")).toBe(3);
    expect(explicitOptionIndex(["2", "4"], "2 or 4")).toBeNull();
    expect(explicitOptionIndex(["2", "4"], "267")).toBeNull();
    expect(explicitOptionIndex(options, "")).toBeNull();
  });

  it("finds boundary-delimited phrases", () => {
    expect(containsBoundaryPhrase("The value is 267.", "267")).toBe(true);
    expect(containsBoundaryPhrase("The value is 267.", "2")).toBe(false);
    expect(containsBoundaryPhrase("Mitosis is cell division.", "mitosis")).toBe(true);
    expect(containsBoundaryPhrase("Mitosis is cell division.", "mitos")).toBe(false);
  });

  it("reports a different positively mentioned option", () => {
    const options = ["273", "270", "269", "267"];
    expect(optionContradiction(options, 3, "The correct answer is D — 267.")).toBeNull();
    expect(optionContradiction(options, 0, "The correct answer is D — 267.")).toBe(3);
    expect(optionContradiction(options, 0, "Option B is also correct.")).toBe(1);
    expect(optionContradiction(["365", "267"], 0, "365 is correct, not 267.")).toBeNull();
  });
});

describe("createExamValidator", () => {
  it("rejects the reported wrong-option fixture", () => {
    const result = createExamValidator(doc).check(mcq({
      source: "The hexadecimal equivalent of binary 101101101 is 365.",
      options: ["273", "270", "269", "267"],
      correctIndex: 3,
      explanation: "The correct answer is 267.",
    }));
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/source.*option|option.*source/i) });
  });

  it("accepts a supported MCQ with a verbatim quote naming exactly the key", () => {
    expect(createExamValidator(doc).check(mcq())).toEqual({ ok: true });
  });

  it("accepts normalized quotes, wrapping quotes, and page-marked documents", () => {
    const normalizedDoc = "[Page 1]\nThe “CELL” — divides.";
    expect(createExamValidator(normalizedDoc).check(mcq({
      prompt: "Which process?",
      source: "the \"CELL\" - divides.",
      options: ["divides", "grows"],
      correctIndex: 0,
      explanation: "The quote names divides.",
    }))).toEqual({ ok: true });

    const wrappedDoc = "The note says “The cell divides.” in chapter one.";
    expect(createExamValidator(wrappedDoc).check(mcq({
      prompt: "Which process?",
      source: "\"The cell divides.\"",
      options: ["divides", "grows"],
      correctIndex: 0,
      explanation: "The quote names divides.",
    }))).toEqual({ ok: true });

    expect(createExamValidator("The cell divides.").check(mcq({
      prompt: "Which process?",
      source: "\"The cell divides.\"",
      options: ["divides", "grows"],
      correctIndex: 0,
      explanation: "The quote names divides.",
    }))).toEqual({ ok: true });
  });

  it("rejects missing, short, ellipsis, page-marker, prompt-copy and fabricated sources", () => {
    const failures = [
      { source: "", pattern: /no.*source/i, document: doc },
      { source: "365", pattern: /too short|12/i, document: doc },
      { source: "The hexadecimal equivalent is 365...", pattern: /ellipsis|verbatim/i, document: doc },
      { source: "The hexadecimal equivalent is 365…", pattern: /ellipsis|verbatim/i, document: doc },
      {
        source: "The hexadecimal equivalent is 365. (p. 2)",
        pattern: /page marker/i,
        document: "The hexadecimal equivalent is 365. (p. 2)",
      },
      {
        source: "The hexadecimal equivalent is 365. [Page 2]",
        pattern: /page marker/i,
        document: "The hexadecimal equivalent is 365. [Page 2]",
      },
      { source: "The hex value equals 365.", pattern: /verbatim/i, document: doc },
      { source: "The hexadecimal equivalent of binary 101101101 is 365. Extra text", pattern: /verbatim/i, document: doc },
    ];
    for (const { source, pattern, document } of failures) {
      const result = createExamValidator(document).check(mcq({ source }));
      expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(pattern) });
    }

    const promptSource = "What is the hexadecimal value?";
    expect(createExamValidator(`Notes. ${promptSource} It is 365.`).check(mcq({
      prompt: promptSource,
      source: promptSource,
      options: ["365", "273"],
      correctIndex: 0,
    }))).toMatchObject({ ok: false, reason: expect.stringMatching(/prompt/i) });
  });

  it("rejects sources that name multiple options, negate the key, or name a different option", () => {
    expect(createExamValidator("The value is 365 and 267.").check(mcq({
      source: "The value is 365 and 267.",
      options: ["365", "267"],
      correctIndex: 0,
    }))).toMatchObject({ ok: false, reason: expect.stringMatching(/more than one option/i) });

    expect(createExamValidator("The value is not 365.").check(mcq({
      source: "The value is not 365.",
      options: ["365", "267"],
      correctIndex: 0,
    }))).toMatchObject({ ok: false, reason: expect.stringMatching(/does not.*correct option|no.*option/i) });

    expect(createExamValidator("The value is 267.").check(mcq({
      source: "The value is 267.",
      options: ["365", "267"],
      correctIndex: 0,
    }))).toMatchObject({ ok: false, reason: expect.stringMatching(/different option|names.*267/i) });

    expect(createExamValidator("The value is 267.").check(mcq({
      source: "The value is 267.",
      options: ["2", "4"],
      correctIndex: 0,
    }))).toMatchObject({ ok: false });
  });

  it("rejects contradicting explanations and true/false generation", () => {
    expect(createExamValidator(doc).check(mcq({
      explanation: "Option B is also correct.",
    }))).toMatchObject({ ok: false, reason: expect.stringMatching(/explanation.*option|other option/i) });

    expect(createExamValidator(doc).check(mcq({
      explanation: "The correct answer is B.",
    }))).toMatchObject({ ok: false, reason: expect.stringMatching(/explanation.*option|other option/i) });

    expect(createExamValidator(doc).check(mcq({
      explanation: "The correct answer is D — 267.",
      options: ["273", "270", "269", "267"],
      correctIndex: 3,
      source: "binary 101101101 is 365",
    }))).toMatchObject({ ok: false });

    expect(createExamValidator(doc).check(mcq({
      kind: "truefalse",
      section: "objective",
      options: undefined,
      correctIndex: undefined,
      correctBoolean: true,
    }))).toMatchObject({ ok: false, reason: expect.stringMatching(/true\/false.*mcq.*objective/i) });
  });

  it("checks objective answers and open-item source quotes", () => {
    const docText = "Cell division notes. Mitosis is the process of cell division. It happens in body cells.";
    const objective = mcq({
      kind: "objective",
      source: "Mitosis is the process of cell division.",
      options: undefined,
      correctIndex: undefined,
      answer: "Mitosis",
      explanation: "The source names mitosis.",
    });
    expect(createExamValidator(docText).check(objective)).toEqual({ ok: true });
    expect(createExamValidator(docText).check({ ...objective, answer: "Meiosis" }))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/answer.*source|source.*answer/i) });
    expect(createExamValidator(docText).check({ ...objective, answer: "" }))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/no answer/i) });
    expect(createExamValidator("The value is 267.").check({
      ...objective,
      source: "The value is 267.",
      answer: "2",
    })).toMatchObject({ ok: false });

    for (const kind of ["theory", "essay", "drawing"] as const) {
      expect(createExamValidator(docText).check({
        ...objective,
        kind,
        section: kind === "drawing" ? "practical" : "theory",
        options: undefined,
        correctIndex: undefined,
        answer: undefined,
        source: "Mitosis is the process of cell division.",
        rubricId: kind === "drawing" ? "drawing-biology" : kind === "essay" ? "coem" : "theory-short",
        criteria: kind === "essay" ? ["Content"] : kind === "theory" ? ["Knowledge"] : undefined,
        imageAnswer: kind === "drawing" ? true : undefined,
      })).toEqual({ ok: true });
    }
  });

  it("exposes convenience wrappers for one question and a paper", () => {
    expect(validateExamQuestion(mcq(), doc)).toEqual({ ok: true });
    expect(validateExamPaper(paper([mcq()]), doc)).toEqual([]);
  });

  it("filters failed questions while preserving ids and recomputing totals", () => {
    const valid = mcq({ id: "question-1", marks: 1 });
    const invalid = mcq({
      id: "question-2",
      source: "This sentence is not in the supplied document.",
      marks: 2,
    });
    const alsoValid = mcq({
      id: "question-3",
      kind: "objective",
      section: "objective",
      options: undefined,
      correctIndex: undefined,
      answer: "365",
      marks: 3,
    });
    const validator = createExamValidator(doc);
    const result = validator.filter(paper([valid, invalid, alsoValid]));
    expect(result.failures).toEqual([{
      index: 1,
      number: 2,
      id: "question-2",
      reason: expect.stringMatching(/verbatim/i),
    }]);
    expect(result.paper?.questions.map(question => question.id)).toEqual(["question-1", "question-3"]);
    expect(result.paper?.totalMarks).toBe(4);
    expect(result.paper?.blueprint).toEqual({ objective: 2, theory: 0, practical: 0 });

    const empty = validator.filter(paper([invalid]));
    expect(empty.paper).toBeNull();
    expect(empty.failures).toHaveLength(1);
  });
});
