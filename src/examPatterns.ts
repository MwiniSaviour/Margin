export type TestMode = "quiz" | "exam";
export type ExamType = "basic" | "standard";
export type QuestionKind = "mcq" | "truefalse" | "objective" | "theory" | "essay" | "drawing";
export type Section = "objective" | "theory" | "practical";
export type BloomLevel = "remember" | "understand" | "apply" | "analyse" | "evaluate" | "create";
export type RubricId = "coem" | "theory-short" | "drawing-biology" | "drawing-technical" | "drawing-general";
export type BlueprintKey = "quiz" | "entrance-basic" | "standard";

export interface RubricSubcheck {
  id: string;
  label: string;
  max: number;
}

export interface RubricCriterion {
  id: string;
  label: string;
  max: number;
  description: string;
  labelOnly?: boolean;
  subchecks?: RubricSubcheck[];
}

export interface Rubric {
  id: RubricId;
  label: string;
  total: number;
  criteria: RubricCriterion[];
  guidance: string[];
}

export interface Blueprint {
  key: BlueprintKey;
  label: string;
  minQuestions: number;
  maxQuestions: number;
  sections: Record<Section, number>;
  marks: Record<Section, number>;
  kinds: QuestionKind[];
  description: string;
}

export const EXAM_PATTERNS_VERSION = 1;

export const blueprints: Record<BlueprintKey, Blueprint> = {
  quiz: {
    key: "quiz",
    label: "Practice quiz",
    minQuestions: 1,
    maxQuestions: 30,
    sections: { objective: 1, theory: 0, practical: 0 },
    marks: { objective: 1, theory: 0, practical: 0 },
    kinds: ["mcq", "truefalse", "objective"],
    description: "Objective-only recall and understanding, one mark per item.",
  },
  "entrance-basic": {
    key: "entrance-basic",
    label: "Entrance (basic) examination",
    minQuestions: 5,
    maxQuestions: 15,
    sections: { objective: 1, theory: 0, practical: 0 },
    marks: { objective: 1, theory: 0, practical: 0 },
    kinds: ["mcq", "truefalse", "objective"],
    description: "Objective-only entrance paper with balanced recall, understanding and application.",
  },
  standard: {
    key: "standard",
    label: "Standard examination",
    minQuestions: 2,
    maxQuestions: 30,
    sections: { objective: 0.5, theory: 0.35, practical: 0.15 },
    marks: { objective: 1, theory: 10, practical: 20 },
    kinds: ["mcq", "truefalse", "objective", "theory", "essay", "drawing"],
    description: "Blended paper: objective items plus theory/essay and optional drawing/practical items with marks.",
  },
};

export const bloomMix: Record<BlueprintKey, Record<BloomLevel, number>> = {
  quiz: { remember: 0.3, understand: 0.3, apply: 0.25, analyse: 0.15, evaluate: 0, create: 0 },
  "entrance-basic": { remember: 0.25, understand: 0.3, apply: 0.25, analyse: 0.2, evaluate: 0, create: 0 },
  standard: { remember: 0.15, understand: 0.2, apply: 0.2, analyse: 0.2, evaluate: 0.15, create: 0.1 },
};

export const difficultyMix: Record<BlueprintKey, Record<"easy" | "medium" | "hard", number>> = {
  quiz: { easy: 0.4, medium: 0.4, hard: 0.2 },
  "entrance-basic": { easy: 0.35, medium: 0.45, hard: 0.2 },
  standard: { easy: 0.2, medium: 0.5, hard: 0.3 },
};

export const mcqRules = {
  optionCount: { min: 3, max: 5, preferred: 4 },
  distractors: [
    "Base distractors on common misconceptions and near misses in the document, not random wrong facts.",
    "Keep options plausible, non-overlapping and of similar length; exactly one is unambiguously best.",
    "Never let wording, length or grammar give away the key.",
  ],
  bannedPhrases: ["all of the above", "none of the above", "all of these", "none of these", "both a and b", "a and b only"],
  stems: [
    "Prefer positive stems; use negative wording only when the topic requires it.",
    "Rotate the correct option across positions rather than favouring one letter.",
    "Make every distractor attractive to a learner who has only partly understood the passage.",
  ],
  correctPositionRotation: ["A", "B", "C", "D", "E"],
};

export const questionStems: Record<"university" | "entrance", Record<BloomLevel, string[]>> = {
  university: {
    remember: ["Which statement accurately defines ...?", "Identify the feature of ... described on this page."],
    understand: ["Which interpretation best explains ...?", "What does the passage imply about ...?"],
    apply: ["Which procedure would correctly apply ...?", "How would this principle be used in ...?"],
    analyse: ["Which distinction does the author draw between ...?", "What assumption underlies the argument about ...?"],
    evaluate: ["Which judgement is best supported by the evidence on ...?", "How convincing is the claim that ...?"],
    create: ["Which design best addresses the requirement described in ...?", "Propose an approach that combines ... with ... ."],
  },
  entrance: {
    remember: ["Which of the following states ...?", "Choose the correct term for ... ."],
    understand: ["Which statement best describes ...?", "What is the meaning of ... in this passage?"],
    apply: ["Which example illustrates ...?", "Which step comes next when ...?"],
    analyse: ["Which difference between ... and ... is correct?", "What can be concluded from ...?"],
    evaluate: [],
    create: [],
  },
};

export const rubrics: Record<RubricId, Rubric> = {
  coem: {
    id: "coem",
    label: "COEM essay marking (Content, Organisation, Expression, Mechanical Accuracy)",
    total: 50,
    criteria: [
      { id: "coem-content", label: "Content", max: 10, description: "Relevant points, accurate facts, adequate development of the topic and use of document evidence." },
      {
        id: "coem-organisation",
        label: "Organisation",
        max: 10,
        description: "Clear introduction, logical paragraphing and coherence, including adherence to instructions and the required length or format.",
        subchecks: [{ id: "coem-adherence", label: "Adherence to instructions", max: 3 }],
      },
      { id: "coem-expression", label: "Expression", max: 20, description: "Clarity, range and appropriateness of vocabulary and sentence structure." },
      { id: "coem-mechanical-accuracy", label: "Mechanical Accuracy", max: 10, description: "Grammar, punctuation, spelling and mechanics; short compositions reduce this proportionally." },
    ],
    guidance: [
      "Mark positively out of 50; do not deduct from a full score for isolated mistakes.",
      "Adherence to instructions is checked inside Organisation, not scored as a fifth criterion.",
      "A composition shorter than the stated minimum reduces Mechanical Accuracy proportionally.",
    ],
  },
  "theory-short": {
    id: "theory-short",
    label: "Short theory answer",
    total: 10,
    criteria: [
      { id: "theory-knowledge", label: "Knowledge", max: 3, description: "Correct facts and terminology from the document." },
      { id: "theory-understanding", label: "Understanding", max: 3, description: "Explanation that shows the meaning of those facts." },
      { id: "theory-application", label: "Application", max: 2, description: "Relevant example, connection or use of the idea." },
      { id: "theory-expression", label: "Expression", max: 2, description: "Clear, ordered and legible answer." },
    ],
    guidance: ["Award marks for correct points present, not for length.", "Accept equivalent wording when the meaning is unambiguous."],
  },
  "drawing-biology": {
    id: "drawing-biology",
    label: "Biological drawing",
    total: 20,
    criteria: [
      { id: "bio-resemblance", label: "Resemblance and proportion", max: 5, description: "Accurate shape, relative sizes and proportions of the observed structure." },
      { id: "bio-lines", label: "Line quality", max: 4, description: "Smooth, continuous single lines of even thickness; no shading, sketching or overlapping strokes." },
      { id: "bio-labels", label: "Labels and label lines", max: 5, labelOnly: true, description: "Straight, non-crossing label lines touching the structure, with horizontal labels outside the drawing." },
      { id: "bio-title-scale", label: "Title and magnification", max: 3, description: "Clear title and stated magnification or scale." },
      { id: "bio-presentation", label: "Annotation quality", max: 3, description: "Neat, uncluttered layout and correct, relevant annotations." },
    ],
    guidance: ["Do not reward artistic shading; accuracy and convention matter.", "A label line that does not touch the structure earns no mark for that label."],
  },
  "drawing-technical": {
    id: "drawing-technical",
    label: "Technical drawing",
    total: 20,
    criteria: [
      { id: "tech-accuracy", label: "Accuracy of form", max: 5, description: "Correct geometry, proportions and features of the requested object." },
      { id: "tech-linework", label: "Line work", max: 4, description: "Clean, consistent line weights with correct visible and hidden lines." },
      { id: "tech-dimensions", label: "Dimensions and scale", max: 4, description: "Correct dimensions, units and stated scale." },
      { id: "tech-conventions", label: "Symbols and conventions", max: 4, description: "Appropriate standard symbols, notation and layout." },
      { id: "tech-presentation", label: "Title and presentation", max: 3, description: "Legible title, tidy arrangement and clear labels." },
    ],
    guidance: ["Judge conformity to the drawing convention, not artistic style.", "Missing dimensions cap the dimensions criterion at zero."],
  },
  "drawing-general": {
    id: "drawing-general",
    label: "General practical drawing",
    total: 20,
    criteria: [
      { id: "general-resemblance", label: "Resemblance to source", max: 5, description: "Faithful representation of the structure or diagram in the document." },
      { id: "general-clarity", label: "Clarity of lines", max: 5, description: "Confident, unshaded, easily distinguishable lines." },
      { id: "general-labels", label: "Labels", max: 4, labelOnly: true, description: "Legible, correctly placed labels with unambiguous leader lines." },
      { id: "general-title-scale", label: "Title and scale", max: 2, description: "Title and scale or magnification where relevant." },
      { id: "general-overall", label: "Overall presentation", max: 4, description: "Orderly layout, completeness and correct annotation." },
    ],
    guidance: ["Use this preset when the task is a drawing but neither biological nor technical conventions dominate.", "Score only what is visible in the submitted work."],
  },
};

export const criterionLabels: Record<string, string> = Object.fromEntries(
  Object.values(rubrics).flatMap(rubric => rubric.criteria.flatMap(criterion => [
    [criterion.id, criterion.label],
    ...(criterion.subchecks ?? []).map(subcheck => [subcheck.id, subcheck.label]),
  ])),
);

export const examPatterns = {
  version: EXAM_PATTERNS_VERSION,
  blueprints,
  bloomMix,
  difficultyMix,
  mcqRules,
  questionStems,
  rubrics,
  criterionLabels,
};

export function blueprintKeyFor(mode: TestMode, examType: ExamType): BlueprintKey {
  return mode === "quiz" ? "quiz" : examType === "basic" ? "entrance-basic" : "standard";
}

export function sectionsForKind(kind: QuestionKind): Section {
  if (kind === "mcq" || kind === "truefalse" || kind === "objective") return "objective";
  if (kind === "drawing") return "practical";
  return "theory";
}

export function allowedKindsFor(mode: TestMode, examType: ExamType): QuestionKind[] {
  return [...blueprints[blueprintKeyFor(mode, examType)].kinds];
}

export function rubricIds(): RubricId[] {
  return Object.keys(rubrics) as RubricId[];
}

export function rubricCriteria(id: RubricId): RubricCriterion[] {
  return rubrics[id].criteria.map(criterion => ({ ...criterion, subchecks: criterion.subchecks?.map(subcheck => ({ ...subcheck })) }));
}

export function applicableCriteria(id: RubricId, labelsRequired = true): RubricCriterion[] {
  return rubricCriteria(id).filter(criterion => labelsRequired || !criterion.labelOnly);
}

export function applicableTotal(id: RubricId, labelsRequired = true): number {
  return applicableCriteria(id, labelsRequired).reduce((sum, criterion) => sum + criterion.max, 0);
}

export function rubricWeights(id: RubricId): Record<string, number> {
  return Object.fromEntries(rubrics[id].criteria.map(criterion => [criterion.id, criterion.max]));
}

export function labelForCriterion(id: string): string {
  return criterionLabels[id] ?? id;
}
