import { describe, expect, it } from "vitest";
import {
  EXAM_PATTERNS_VERSION,
  allowedKindsFor,
  applicableCriteria,
  applicableTotal,
  blueprintKeyFor,
  blueprints,
  bloomMix,
  criterionLabels,
  difficultyMix,
  examPatterns,
  labelForCriterion,
  mcqRules,
  questionStems,
  rubricCriteria,
  rubricIds,
  rubricWeights,
  rubrics,
  sectionsForKind,
} from "./examPatterns";

describe("local exam pattern data", () => {
  it("is a versioned local object with every rule group and no network calls", () => {
    expect(EXAM_PATTERNS_VERSION).toBeGreaterThan(0);
    expect(examPatterns.version).toBe(EXAM_PATTERNS_VERSION);
    expect(examPatterns.blueprints).toBe(blueprints);
    expect(examPatterns.bloomMix).toBe(bloomMix);
    expect(examPatterns.difficultyMix).toBe(difficultyMix);
    expect(examPatterns.mcqRules).toBe(mcqRules);
    expect(examPatterns.questionStems).toBe(questionStems);
    expect(examPatterns.rubrics).toBe(rubrics);
    expect(examPatterns.criterionLabels).toBe(criterionLabels);
  });

  it("defines quiz, entrance and standard blueprints with valid ranges and mixes", () => {
    expect(Object.keys(blueprints)).toEqual(["quiz", "entrance-basic", "standard"]);
    expect(blueprints.quiz).toMatchObject({ minQuestions: 1, maxQuestions: 30 });
    expect(blueprints["entrance-basic"]).toMatchObject({ minQuestions: 5, maxQuestions: 15 });
    expect(blueprints.standard).toMatchObject({ minQuestions: 2, maxQuestions: 30 });
    for (const blueprint of Object.values(blueprints)) {
      expect(blueprint.minQuestions).toBeLessThanOrEqual(blueprint.maxQuestions);
      expect(Object.values(blueprint.sections).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
      const mix = bloomMix[blueprint.key];
      expect(Object.values(mix).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
      expect(Object.values(difficultyMix[blueprint.key]).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
    }
    expect(blueprints.quiz.kinds).toEqual(["mcq", "truefalse", "objective"]);
    expect(blueprints["entrance-basic"].kinds).toEqual(["mcq", "truefalse", "objective"]);
    expect(blueprints.standard.kinds).toContain("drawing");
    expect(blueprints.standard.kinds).toContain("essay");
    expect(blueprintKeyFor("quiz", "standard")).toBe("quiz");
    expect({ quiz: [blueprints.quiz.minQuestions, blueprints.quiz.maxQuestions], basic: [blueprints["entrance-basic"].minQuestions, blueprints["entrance-basic"].maxQuestions], standard: [blueprints.standard.minQuestions, blueprints.standard.maxQuestions] })
      .toEqual({ quiz: [1, 30], basic: [5, 15], standard: [2, 30] });
    expect(blueprintKeyFor("quiz", "standard")).toBe("quiz");
    expect(blueprintKeyFor("exam", "basic")).toBe("entrance-basic");
    expect(blueprintKeyFor("exam", "standard")).toBe("standard");
  });

  it("records MCQ distractor rules and university/entrance stems", () => {
    expect(mcqRules.optionCount).toMatchObject({ min: 3, max: 5 });
    expect(mcqRules.optionCount.min).toBeLessThanOrEqual(mcqRules.optionCount.preferred);
    expect(mcqRules.bannedPhrases).toContain("all of the above");
    expect(mcqRules.distractors.join(" ")).toMatch(/misconception/i);
    for (const level of ["remember", "understand", "apply", "analyse", "evaluate", "create"] as const) {
      expect(questionStems.university[level].length).toBeGreaterThan(0);
      expect(questionStems.entrance[level]).toBeDefined();
    }
    expect(questionStems.entrance.remember.join(" ")).toMatch(/Which of the following/);
  });

  it("keeps COEM and drawing weights consistent with their labels", () => {
    expect(rubricIds()).toEqual(["coem", "theory-short", "drawing-biology", "drawing-technical", "drawing-general"]);
    expect(rubrics.coem.total).toBe(50);
    expect(rubrics.coem.criteria.map(criterion => [criterion.label, criterion.max])).toEqual([
      ["Content", 10], ["Organisation", 10], ["Expression", 20], ["Mechanical Accuracy", 10],
    ]);
    expect(rubrics.coem.criteria[1].subchecks?.[0]).toMatchObject({ id: "coem-adherence", label: "Adherence to instructions" });
    expect(rubrics.coem.guidance.join(" ")).toMatch(/not scored as a fifth criterion/i);
    for (const id of rubricIds()) {
      const rubric = rubrics[id];
      expect(rubric.total).toBe(rubric.criteria.reduce((sum, criterion) => sum + criterion.max, 0));
      expect(rubricWeights(id)).toEqual(Object.fromEntries(rubric.criteria.map(criterion => [criterion.id, criterion.max])));
      expect(rubricCriteria(id).map(criterion => criterion.id)).toEqual(rubric.criteria.map(criterion => criterion.id));
      for (const criterion of rubric.criteria) {
        expect(criterionLabels[criterion.id]).toBe(criterion.label);
        expect(labelForCriterion(criterion.id)).toBe(criterion.label);
      }
    }
    for (const id of ["drawing-biology", "drawing-technical", "drawing-general"] as const) {
      expect(rubrics[id].total).toBe(20);
      expect(rubrics[id].criteria.some(criterion => /label|symbol/i.test(criterion.label))).toBe(true);
    }
    expect(labelForCriterion("unknown-id")).toBe("unknown-id");
  });

  it("marks label-only drawing criteria so they can be excluded without labels", () => {
    expect(rubrics["drawing-biology"].criteria.find(criterion => criterion.id === "bio-labels")?.labelOnly).toBe(true);
    expect(rubrics["drawing-general"].criteria.find(criterion => criterion.id === "general-labels")?.labelOnly).toBe(true);
    expect(rubrics["drawing-technical"].criteria.some(criterion => criterion.labelOnly)).toBe(false);
    expect(applicableCriteria("drawing-biology", true).map(criterion => criterion.id))
      .toEqual(["bio-resemblance", "bio-lines", "bio-labels", "bio-title-scale", "bio-presentation"]);
    expect(applicableCriteria("drawing-biology", false).map(criterion => criterion.id))
      .toEqual(["bio-resemblance", "bio-lines", "bio-title-scale", "bio-presentation"]);
    expect(applicableTotal("drawing-biology", true)).toBe(20);
    expect(applicableTotal("drawing-biology", false)).toBe(15);
    expect(applicableTotal("drawing-general", true)).toBe(20);
    expect(applicableTotal("drawing-general", false)).toBe(16);
    expect(applicableTotal("drawing-technical", true)).toBe(20);
    expect(applicableTotal("drawing-technical", false)).toBe(20);
    expect(applicableTotal("coem", false)).toBe(50);
  });

  it("maps question kinds to sections and limits kinds by mode", () => {
    for (const kind of ["mcq", "truefalse", "objective"] as const) expect(sectionsForKind(kind)).toBe("objective");
    for (const kind of ["theory", "essay"] as const) expect(sectionsForKind(kind)).toBe("theory");
    expect(sectionsForKind("drawing")).toBe("practical");
    expect(allowedKindsFor("quiz", "standard")).not.toContain("essay");
    expect(allowedKindsFor("exam", "basic")).not.toContain("drawing");
    expect(allowedKindsFor("exam", "standard")).toContain("drawing");
  });
});
