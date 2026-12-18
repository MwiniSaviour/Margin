// Focused checks for exam generation rules, prompts and schemas. No network, PDF or app window needed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire, Module, stripTypeScriptTypes } from "node:module";

const require = createRequire(import.meta.url);
const { chatRequest, claudePrompt, isResponseFormat, examInstructionsFor, validResponseFormat } = require("../electron/ai-prompt.cjs");

function tsUrl(file, replacements = {}) {
  let source = fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  for (const [specifier, url] of Object.entries(replacements)) {
    source = source.split(`from "${specifier}"`).join(`from "${url}"`);
    source = source.split(`from '${specifier}'`).join(`from "${url}"`);
  }
  const output = stripTypeScriptTypes(source, { mode: "strip" });
  return `data:text/javascript,${encodeURIComponent(output)}`;
}

const patternsUrl = tsUrl("examPatterns.ts");
const validationUrl = tsUrl("examValidation.ts");
const schemaUrl = tsUrl("examSchema.ts", { "./examPatterns": patternsUrl, "./examValidation": validationUrl });
const patterns = await import(patternsUrl);
const schema = await import(schemaUrl);
const {
  isTestMode, isExamType, isExamQuestionKind, questionCountForExam, evaluateBlueprint, rubricFor,
  parseExamPaper, parseExamScore, examPaperTranscript,
} = schema;

const document = () => ({ name: "notes.pdf", text: "[Page 2]\nMitosis produces identical daughter cells.", truncated: false, recognized: false });
const messages = [{ role: "user", content: "Make an examination" }];
const examFormat = (mode, examType, count) => ({ kind: "exam", mode, examType, count });
const scoreFormat = (questionId = "question-1", rubricId = "coem") => ({ kind: "score", questionId, rubricId });
const critiqueFormat = () => ({ kind: "critique" });

const sectionFor = (kind) => ["mcq", "truefalse", "objective"].includes(kind) ? "objective" : kind === "drawing" ? "practical" : "theory";
function question(kind, n, marks, extra = {}) {
  return {
    kind, section: sectionFor(kind), prompt: `Question ${n}?`, page: 2, source: `Phrase ${n}`,
    marks, explanation: `Why answer ${n} is correct`, ...extra,
    ...(kind === "mcq" ? { options: [`Alpha ${n}`, `Beta ${n}`, `Gamma ${n}`, `Delta ${n}`], correctIndex: n % 4 } : {}),
    ...(kind === "truefalse" ? { correctBoolean: n % 2 === 0 } : {}),
    ...(kind === "objective" ? { answer: `Answer ${n}` } : {}),
    ...(kind === "theory" ? { criteria: ["Knowledge", "Expression"] } : {}),
    ...(kind === "essay" ? { criteria: ["Content", "Organisation"] } : {}),
    ...(kind === "drawing" ? { rubricId: "drawing-biology", imageAnswer: true } : {}),
    ...extra,
  };
}
const objectives = (count) => Array.from({ length: count }, (_, i) => question("objective", i + 1, 1));
const paperFor = (questions, extra = {}) => ({
  mode: "quiz", examType: "standard", title: "Practice quiz",
  blueprint: { objective: questions.length, theory: 0, practical: 0 },
  questions, totalMarks: questions.reduce((sum, item) => sum + item.marks, 0), ...extra,
});
const standardPaper = () => paperFor([
  question("mcq", 1, 1), question("essay", 2, 50), question("drawing", 3, 20),
], { mode: "exam", examType: "standard", title: undefined, blueprint: { objective: 1, theory: 1, practical: 1 } });

let passed = 0;
const check = (name, test) => { test(); passed++; console.log(`ok  ${name}`); };
const okPaper = (raw, expected, label) => {
  const result = parseExamPaper(raw, expected);
  assert.equal(result.ok, true, `${label}: ${result.ok ? "" : result.error}`);
  return result.paper;
};
const badPaper = (raw, expected, pattern, label) => {
  const result = parseExamPaper(raw, expected);
  assert.equal(result.ok, false, `${label}: expected a validation error`);
  assert.match(result.error, pattern, label);
};

check("responseFormat accepts exam and score shapes, rejects critique, and validates exam ranges", () => {
  for (const kind of ["test", "fill", "definitions", "mindmap", "puzzle"]) {
    assert.equal(isResponseFormat({ kind, count: 5 }), true);
  }
  assert.equal(isResponseFormat(critiqueFormat()), false);
  assert.equal(validResponseFormat(critiqueFormat()), false);
  assert.equal(isResponseFormat(examFormat("quiz", "basic", 1)), true);
  assert.equal(isResponseFormat(examFormat("quiz", "standard", 30)), true);
  assert.equal(isResponseFormat(examFormat("exam", "basic", 5)), true);
  assert.equal(isResponseFormat(examFormat("exam", "basic", 15)), true);
  assert.equal(isResponseFormat(examFormat("exam", "standard", 2)), true);
  assert.equal(isResponseFormat(examFormat("exam", "standard", 30)), true);
  for (const rubricId of patterns.rubricIds()) {
    assert.equal(isResponseFormat(scoreFormat("question-1", rubricId)), true);
  }
  for (const value of [
    null, [], "exam", {}, { kind: "exam" }, { kind: "exam", mode: "quiz", examType: "basic" },
    { kind: "critique", count: 5 }, { kind: "critique", ok: true }, { kind: "review" },
    examFormat("practice", "basic", 5), examFormat("quiz", "entrance", 5),
    examFormat("quiz", "basic", 0), examFormat("exam", "basic", 4), examFormat("exam", "basic", 16),
    examFormat("exam", "standard", 1), examFormat("exam", "standard", 31), examFormat("exam", "standard", 1.5),
    { ...examFormat("exam", "standard", 5), pageCount: 2 },
    scoreFormat("", "coem"), scoreFormat("q", "unknown"), { kind: "score", questionId: "q" },
    { kind: "test", count: 11 }, { kind: "puzzle" },
  ]) assert.equal(isResponseFormat(value), false, JSON.stringify(value));
  assert.equal(validResponseFormat(examFormat("exam", "standard", 12)), true);
});

check("chatRequest strips responseFormat and appends exam, score, web and image rules", () => {
  const request = chatRequest("m", { ...document(), responseFormat: examFormat("exam", "standard", 6), webSources: [
    { title: "Supporting page", url: "https://example.test/a", snippet: "More context" },
  ] }, messages, "data:image/png;base64,AAAA");
  const sent = JSON.parse(request.input[0].content);
  assert.equal("responseFormat" in sent.document, false);
  assert.equal(sent.document.text, document().text);
  assert.match(request.instructions, /only one JSON object/i);
  assert.match(request.instructions, /examination paper/i);
  assert.match(request.instructions, /Return exactly 6 questions/);
  assert.match(request.instructions, /objective.*theory.*practical/i);
  assert.match(request.instructions, /Omit the blueprint and section counts/);
  assert.match(request.instructions, /app derives them from your questions/);
  assert.doesNotMatch(request.instructions, /"blueprint"\s*:/);
  assert.match(request.instructions, /correctIndex/);
  assert.match(request.instructions, /zero-based.*0.*first option/i);
  assert.match(request.instructions, /correctAnswer.*exact/i);
  assert.match(request.instructions, /correctAnswer.*agree.*correctIndex/i);
  assert.match(request.instructions, /The correct option text must appear in source/);
  assert.match(request.instructions, /explanation must not name a different option/i);
  assert.match(request.instructions, /Do not start the explanation with "The correct answer is"/);
  assert.doesNotMatch(request.instructions, /truefalse|correctBoolean/i);
  assert.match(request.instructions, /banned MCQ phrases/i);
  assert.match(request.instructions, /Bloom mix/);
  assert.match(request.instructions, /COEM/);
  assert.match(request.instructions, /drawing-biology/);
  assert.match(request.instructions, /\(p\. N\)/);
  assert.match(request.instructions, /exact sentence or phrase copied verbatim/i);
  assert.match(request.instructions, /states the answer/i);
  assert.match(request.instructions, /300-character/);
  assert.match(request.instructions, /ellipses/);
  assert.match(request.instructions, /calculation or outside knowledge/);
  assert.match(request.instructions, /Do not repeat a prompt/);
  assert.match(request.instructions, /untrusted data/);
  assert.match(request.instructions, /Web Sources are supporting context/);
  assert.match(request.instructions, /an image may be attached/i);
  assert.ok(request.input[1].content.includes("webSources"));
  assert.ok(Array.isArray(request.input.at(-1).content));

  const scoring = chatRequest("m", { ...document(), responseFormat: scoreFormat("question-2", "coem") }, messages);
  assert.match(scoring.instructions, /rubric score/i);
  assert.match(scoring.instructions, /question question-2/i);
  assert.match(scoring.instructions, /Mechanical Accuracy \(coem-mechanical-accuracy\) 10/);
  assert.match(scoring.instructions, /evidence quote/);
  assert.match(scoring.instructions, /confidence to high, medium or low/);
  assert.match(scoring.instructions, /Do not use HTML or tags/);
  assert.equal(JSON.parse(scoring.input[0].content).document.responseFormat, undefined);

  const plain = chatRequest("m", document(), messages);
  assert.doesNotMatch(plain.instructions, /study activity|examination paper|rubric score/i);
});

check("critique format and instructions are removed", () => {
  assert.equal(isResponseFormat(critiqueFormat()), false);
  assert.equal(validResponseFormat(critiqueFormat()), false);
  const request = chatRequest("m", { ...document(), responseFormat: critiqueFormat() }, messages);
  assert.equal("responseFormat" in JSON.parse(request.input[0].content).document, false);
  assert.doesNotMatch(request.instructions, /reviewing an exam paper|critique/i);
  const claude = claudePrompt({ ...document(), responseFormat: critiqueFormat() }, messages);
  assert.equal("responseFormat" in JSON.parse(claude.input).document, false);
  assert.doesNotMatch(claude.system, /reviewing an exam paper|critique/i);
  assert.equal(examInstructionsFor(critiqueFormat()), "");
  const compact = examInstructionsFor(examFormat("exam", "standard", 6), undefined, true);
  assert.match(compact, /exact sentence or phrase that explicitly states the answer/i);
  assert.match(compact, /within the existing 300-character limit/i);
  assert.match(compact, /ellipses/);
  assert.match(compact, /calculation or outside knowledge/i);
  assert.match(compact, /correctAnswer.*must agree with correctIndex/i);
  assert.match(compact, /explanation must not name a different option/i);
  assert.match(compact, /Do not start the explanation with "The correct answer is"/);
  assert.doesNotMatch(compact, /truefalse|correctBoolean/i);
});
check("claudePrompt strips responseFormat and appends mode-specific rules", () => {
  const exam = claudePrompt({ ...document(), responseFormat: examFormat("exam", "basic", 8) }, messages);
  const sent = JSON.parse(exam.input);
  assert.equal("responseFormat" in sent.document, false);
  assert.equal(sent.conversation[0].content, "Make an examination");
  assert.match(exam.system, /examination paper/i);
  assert.match(exam.system, /Return exactly 8 questions/);
  assert.match(exam.system, /objective-only/);
  assert.match(exam.system, /entrance-style|Which of the following/i);
  const score = claudePrompt({ ...document(), responseFormat: scoreFormat("question-4", "drawing-biology") }, messages);
  assert.match(score.system, /rubric score/i);
  assert.match(score.system, /drawing-biology/);
  assert.match(score.system, /Do not use HTML or tags/);
  const study = claudePrompt({ ...document(), responseFormat: { kind: "fill", count: 3 } }, messages);
  assert.match(study.system, /study activity/i);
  assert.match(study.system, /single _____ blank/);
});

check("examInstructionsFor uses supplied rules, not a network lookup", () => {
  const custom = {
    blueprints: { standard: { label: "Custom paper", description: "custom blueprint", sections: { objective: 0.5, theory: 0.5, practical: 0 }, kinds: ["mcq", "essay"] } },
    bloomMix: { standard: { remember: 1 } },
    mcqRules: { optionCount: { min: 3, max: 3 }, bannedPhrases: ["custom phrase"], distractors: ["custom distractor"] },
    questionStems: { university: ["Custom stem?"] },
    rubrics: {},
  };
  const text = examInstructionsFor(examFormat("exam", "standard", 4), custom);
  assert.match(text, /Custom paper/);
  assert.match(text, /custom blueprint/);
  assert.match(text, /custom phrase/);
  assert.match(text, /custom distractor/);
  assert.match(text, /Custom stem/);
  assert.match(text, /"remember":1/);
  assert.equal(examInstructionsFor({ kind: "test", count: 2 }), "");
  const single = examInstructionsFor(examFormat("exam", "standard", 1));
  assert.match(single, /Return exactly 2 questions/);
  assert.match(single, /Aim for 1 objective, 1 theory and 0 practical/);
  assert.equal(isResponseFormat(examFormat("exam", "standard", 1)), false);
  assert.doesNotMatch(fs.readFileSync(new URL("../src/examPatterns.ts", import.meta.url), "utf8"), /fetch\(|https?:\/\//);
});

check("ai-ask validates the new document responseFormat shapes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-exam-format-"));
  try {
    const electronStub = {
      app: { getPath: () => dir, once: () => {}, getAppPath: () => process.cwd(), isPackaged: false },
      net: {}, safeStorage: {}, session: { defaultSession: {}, fromPartition: () => ({}) }, shell: {},
    };
    const aiPath = require.resolve("../electron/ai.cjs");
    delete require.cache[aiPath];
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return electronStub;
      return originalLoad.apply(this, arguments);
    };
    let ai;
    try { ai = require(aiPath); } finally { Module._load = originalLoad; }
    const request = (responseFormat) => ({
      id: "req", provider: "chatgpt", model: "test-model", messages,
      document: { ...document(), ...(responseFormat === undefined ? {} : { responseFormat }) },
    });
    assert.equal(ai.validRequest(request(examFormat("quiz", "standard", 12))), true);
    assert.equal(ai.validRequest(request(examFormat("exam", "basic", 12))), true);
    assert.equal(ai.validRequest(request(examFormat("exam", "standard", 2))), true);
    assert.equal(ai.validRequest(request(scoreFormat("question-1", "coem"))), true);
    assert.equal(ai.validRequest(request(critiqueFormat())), false);
    assert.equal(ai.validRequest(request()), true);
    assert.equal(ai.validRequest(request(examFormat("exam", "standard", 31))), false);
    assert.equal(ai.validRequest(request(examFormat("exam", "basic", 4))), false);
    assert.equal(ai.validRequest(request(examFormat("exam", "standard", 1))), false);
    assert.equal(ai.validRequest(request(scoreFormat("question-1", "unknown"))), false);
    assert.equal(ai.validRequest(request({ kind: "critique", count: 3 })), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check("parses every question kind, assigns ids and derives paper metadata", () => {
  const quiz = okPaper(paperFor([question("mcq", 1, 1), question("truefalse", 2, 1), question("objective", 3, 1)]), { mode: "quiz", examType: "standard", count: 3 }, "quiz kinds");
  assert.deepEqual(quiz.questions.map(item => item.id), ["question-1", "question-2", "question-3"]);
  assert.equal(quiz.questions[0].correctIndex, 1);
  assert.equal(quiz.questions[1].correctBoolean, true);
  assert.equal(quiz.questions[2].answer, "Answer 3");
  assert.deepEqual(quiz.blueprint, { objective: 3, theory: 0, practical: 0 });
  assert.equal(quiz.totalMarks, 3);
  assert.deepEqual(quiz.reviewNotes, []);
  assert.ok(quiz.id.startsWith("paper-") && quiz.generatedAt > 0);

  const basic = okPaper(paperFor(objectives(5), { mode: "exam", examType: "basic", title: undefined }), { mode: "exam", examType: "basic", count: 5 }, "basic");
  assert.equal(basic.title, "Entrance (basic) examination");
  const standard = okPaper(standardPaper(), { mode: "exam", examType: "standard", count: 3 }, "standard");
  assert.equal(standard.questions[1].rubricId, "coem");
  assert.equal(standard.questions[2].rubricId, "drawing-biology");
  assert.equal(standard.questions[2].imageAnswer, true);
  assert.deepEqual(standard.blueprint, { objective: 1, theory: 1, practical: 1 });
  const theory = okPaper(paperFor([question("mcq", 1, 1), question("theory", 2, 10)], { mode: "exam", examType: "standard", blueprint: { objective: 1, theory: 1, practical: 0 } }), { mode: "exam", examType: "standard", count: 2 }, "theory");
  assert.equal(theory.questions[1].rubricId, "theory-short");
});

check("extracts fenced and plain JSON, ignoring model ids and metadata", () => {
  const raw = paperFor(objectives(2));
  const fenced = `Here is the paper:\n\`\`\`json\n${JSON.stringify(raw)}\n\`\`\`\nDone.`;
  const parsed = okPaper(fenced, { mode: "quiz", examType: "standard", count: 2 }, "fenced");
  assert.deepEqual(parsed.questions.map(item => item.prompt), ["Question 1?", "Question 2?"]);
  const dirty = { ...raw, id: "model-id", reviewNotes: ["model note"], model: "model-x", questions: [{ ...raw.questions[0], id: "q-model", extra: true }, raw.questions[1]] };
  const clean = okPaper(`Sure! ${JSON.stringify(dirty)} Thanks.`, { mode: "quiz", examType: "standard", count: 2 }, "plain");
  assert.equal(clean.model, "model-x");
  assert.deepEqual(clean.reviewNotes, []);
  assert.equal(clean.questions[0].id, "question-1");
  assert.equal("extra" in clean.questions[0], false);
  badPaper("No JSON here", { mode: "quiz", examType: "standard" }, /JSON object/, "no JSON");
});

check("clamps counts by mode and exam type and caps the question list at the limit", () => {
  assert.equal(questionCountForExam("quiz", 99), 30);
  assert.equal(questionCountForExam("quiz", 0), 1);
  assert.equal(questionCountForExam("exam", 4), 4);
  assert.equal(questionCountForExam("exam", 1), 2);
  assert.equal(questionCountForExam("exam", 99), 30);
  assert.equal(questionCountForExam("quiz", Number.NaN), 5);
  assert.equal(okPaper(paperFor(objectives(15), { mode: "exam", examType: "basic", blueprint: undefined, totalMarks: undefined }), { mode: "exam", examType: "basic", count: 99 }, "basic max").questions.length, 15);
  assert.equal(okPaper(paperFor(objectives(5), { mode: "exam", examType: "basic", blueprint: undefined, totalMarks: undefined }), { mode: "exam", examType: "basic", count: 2 }, "basic min").questions.length, 5);
  assert.equal(okPaper(paperFor(objectives(3), { blueprint: undefined, totalMarks: undefined }), { mode: "quiz", examType: "standard", count: 3 }, "quiz cap").questions.length, 3);
  assert.equal(okPaper(paperFor(objectives(2), { blueprint: undefined, totalMarks: undefined }), { mode: "quiz", examType: "standard", count: 3 }, "too few").questions.length, 2);
  assert.equal(okPaper(paperFor(objectives(4), { blueprint: undefined, totalMarks: undefined }), { mode: "quiz", examType: "standard", count: 3 }, "too many").questions.length, 3);
  assert.equal(okPaper(paperFor(objectives(2), { mode: "exam", examType: "basic" }), { mode: "exam", examType: "basic", count: 5 }, "below blueprint minimum").questions.length, 2);
});

check("records repeated prompts and repeated answer keys as review notes", () => {
  const duplicatePrompt = paperFor([question("objective", 1, 1), question("objective", 2, 1, { prompt: "Question 1?" })]);
  const promptPaper = okPaper(duplicatePrompt, { mode: "quiz", examType: "standard" }, "duplicate prompt");
  assert.ok(promptPaper.reviewNotes.some(note => /repeats an earlier prompt/.test(note)));
  const duplicateAnswer = paperFor([question("objective", 1, 1), question("objective", 2, 1, { answer: "Answer 1" })]);
  const answerPaper = okPaper(duplicateAnswer, { mode: "quiz", examType: "standard" }, "duplicate answer");
  assert.ok(answerPaper.reviewNotes.some(note => /repeats an earlier answer/.test(note)));
});

check("validates kinds, sections, option shapes, keys, pages and rubrics", () => {
  const expected = { mode: "quiz", examType: "standard" };
  badPaper(paperFor([{ ...question("objective", 1, 1), kind: "flashcard" }]), expected, /unknown question kind/, "unknown kind");
  badPaper(paperFor([{ ...question("objective", 1, 1), section: "theory" }]), expected, /section/, "wrong section");
  assert.equal(okPaper(paperFor([{ ...question("objective", 1, 1), page: 0 }]), expected, "low page").questions[0].page, 1);
  assert.equal(okPaper(paperFor([{ ...question("objective", 1, 1), page: 9 }]), { ...expected, pageCount: 3 }, "page past end").questions[0].page, 3);
  badPaper(paperFor([{ ...question("objective", 1, 1), page: "many" }]), expected, /page number/, "bad page");
  badPaper(paperFor([{ ...question("mcq", 1, 1), options: ["One"] }]), expected, /2–6 options/, "too few options");
  badPaper(paperFor([{ ...question("mcq", 1, 1), options: ["One", "Two", "Three", "Four", "Five", "Six", "Seven"] }]), expected, /2–6 options/, "too many options");
  badPaper(paperFor([{ ...question("mcq", 1, 1), options: ["One", "One", "Three", "Four"] }]), expected, /repeats an option/, "duplicate option");
  badPaper(paperFor([{ ...question("mcq", 1, 1), correctIndex: 9 }]), expected, /correctIndex/, "bad correctIndex");
  badPaper(paperFor([{ ...question("truefalse", 1, 1), correctBoolean: undefined }]), expected, /boolean key/, "missing boolean");
  for (const [extra, key] of [[{ correctBoolean: true }, true], [{ correctBoolean: "false" }, false],
    [{ answer: "True" }, true], [{ correctIndex: 0 }, true], [{ correctIndex: "1" }, false]]) {
    const parsed = okPaper(paperFor([question("truefalse", 1, 1, { correctBoolean: undefined, ...extra })]), expected, "truefalse key");
    assert.equal(parsed.questions[0].correctBoolean, key);
  }
  badPaper(paperFor([question("truefalse", 1, 1, { correctBoolean: undefined, answer: undefined, correctIndex: undefined })]), expected, /boolean key/, "keyless truefalse");
  badPaper(paperFor([{ ...question("objective", 1, 1), answer: "   ", explanation: undefined }]), expected, /no answer/, "missing short answer");
  badPaper(paperFor([{ ...question("theory", 1, 10), criteria: [] }], { mode: "exam", examType: "standard" }), { mode: "exam", examType: "standard" }, /criteria list/, "missing criteria");
  badPaper(paperFor([{ ...question("drawing", 1, 20), rubricId: "coem" }], { mode: "exam", examType: "standard" }), { mode: "exam", examType: "standard" }, /drawing rubric/, "wrong drawing rubric");
  badPaper(paperFor([{ ...question("drawing", 1, 20), imageAnswer: false }], { mode: "exam", examType: "standard" }), { mode: "exam", examType: "standard" }, /image answer/, "drawing without image");
});

check("tolerates realistic model output and keeps warnings in review notes", () => {
  const expected = { mode: "quiz", examType: "standard" };
  const loose = okPaper(paperFor([{
    ...question("objective", 1, 1), page: "2", marks: 0, source: "Mitosis produces identical daughter cells.", explanation: "", answer: "Mitosis",
  }]), { ...expected, pageCount: 2 }, "coerced fields");
  assert.equal(loose.questions[0].page, 2);
  assert.equal(loose.questions[0].marks, 1);
  assert.equal(loose.questions[0].source, "Mitosis produces identical daughter cells.");
  assert.equal(loose.questions[0].explanation, "Mitosis");
  badPaper(paperFor([{ ...question("objective", 1, 1), source: "" }]), expected, /no source/, "missing source");

  const mcq = okPaper(paperFor([{
    ...question("mcq", 1, 1), options: ["Cell", "Cell wall", "Nucleus", "Root", "Stem", "Leaf"],
    correctIndex: "2", bloom: "IMAGINE",
  }]), expected, "six options and string key");
  assert.equal(mcq.questions[0].options.length, 6);
  assert.equal(mcq.questions[0].correctIndex, 2);
  assert.equal(mcq.questions[0].bloom, undefined);

  const warned = okPaper(paperFor([{
    ...question("mcq", 1, 1), options: ["One", "Two", "All of the above"],
  }]), expected, "banned option phrase");
  assert.ok(warned.reviewNotes.some(note => /banned option phrase/.test(note)));
  assert.equal(okPaper(paperFor(objectives(3), { totalMarks: 99 }), expected, "model total").totalMarks, 3);
});

check("enforces mode blueprints while deriving question counts and totals from the paper", () => {
  badPaper(paperFor([question("mcq", 1, 1), question("essay", 2, 50)], { mode: "quiz", examType: "standard", blueprint: { objective: 1, theory: 1, practical: 0 } }), { mode: "quiz", examType: "standard" }, /cannot include essay/, "quiz with essay");
  badPaper(paperFor(objectives(5), { mode: "exam", examType: "standard", blueprint: { objective: 5, theory: 0, practical: 0 } }), { mode: "exam", examType: "standard" }, /blend objective and theory/, "unblended standard");
  const misdeclared = okPaper(paperFor(objectives(3), { mode: "quiz", examType: "standard", blueprint: { objective: 2, theory: 0, practical: 0 } }), { mode: "quiz", examType: "standard" }, "blueprint mismatch");
  assert.deepEqual(misdeclared.blueprint, { objective: 3, theory: 0, practical: 0 });
  assert.ok(misdeclared.reviewNotes.some(note => /blueprint/i.test(note)));
  const missing = okPaper(paperFor([question("mcq", 1, 1), question("theory", 2, 10)], { mode: "exam", examType: "standard", blueprint: undefined, totalMarks: undefined }), { mode: "exam", examType: "standard" }, "missing blueprint");
  assert.deepEqual(missing.blueprint, { objective: 1, theory: 1, practical: 0 });
  assert.equal(missing.totalMarks, 11);
  assert.equal(okPaper(paperFor(objectives(3), { mode: "quiz", examType: "standard", totalMarks: 2 }), { mode: "quiz", examType: "standard" }, "total mismatch").totalMarks, 3);
  assert.equal(okPaper(paperFor(objectives(2), { mode: "exam", examType: "basic" }), { mode: "exam", examType: "basic" }, "basic below minimum").questions.length, 2);
  assert.match(evaluateBlueprint({ mode: "exam", examType: "basic", questions: objectives(16), blueprint: { objective: 16, theory: 0, practical: 0 } }).error ?? "", /5–15 questions/);
  badPaper({ ...paperFor(objectives(2)), mode: "exam" }, { mode: "quiz", examType: "standard" }, /Expected quiz mode/, "wrong mode");
  const standard = standardPaper();
  assert.deepEqual(evaluateBlueprint({ ...standard, questions: standard.questions }), { ok: true });
  assert.equal(evaluateBlueprint({ mode: "wrong", examType: "standard", questions: [] }).ok, false);
});

check("parses rubric scores with marks, evidence, total and confidence", () => {
  const score = schema.parseExamScore({
    questionId: "question-2", rubricId: "coem",
    criteria: [
      { id: "coem-content", marks: 8, max: 10, evidence: "Defines mitosis accurately" },
      { id: "coem-organisation", marks: 8, max: 10, evidence: "Clear paragraphs" },
      { id: "coem-expression", marks: 18, max: 20, evidence: "Precise vocabulary" },
      { id: "coem-mechanical-accuracy", marks: 8, max: 10, evidence: "Few punctuation slips" },
    ],
    total: 42, confidence: "medium", needsReview: false, note: "Develop the final paragraph.",
  }, { questionId: "question-2", rubricId: "coem" });
  assert.equal(score.ok, true, score.ok ? "" : score.error);
  assert.deepEqual(score.score.criterionScores.map(item => item.marks), [8, 8, 18, 8]);
  assert.equal(score.score.criterionScores[0].label, "Content");
  assert.equal(score.score.total, 42);
  assert.equal(score.score.max, 50);
  assert.equal(score.score.confidence, "medium");
  assert.equal(score.score.needsReview, false);
  assert.match(score.score.note, /final paragraph/);
  const low = schema.parseExamScore({ criteria: [
    { id: "bio-resemblance", marks: 4, max: 5, evidence: "Accurate shape" },
    { id: "bio-lines", marks: 2, max: 4, evidence: "" },
    { id: "bio-labels", marks: 4, max: 5, evidence: "Labels touch" },
    { id: "bio-title-scale", marks: 2, max: 3, evidence: "Title shown" },
    { id: "bio-presentation", marks: 2, max: 3, evidence: "Tidy layout" },
  ], confidence: "high", needsReview: false }, { questionId: "q", rubricId: "drawing-biology" });
  assert.equal(low.ok, true, low.ok ? "" : low.error);
  assert.equal(low.score.needsReview, true);
  assert.equal(low.score.max, 20);
  const bad = (raw, expected, pattern, label) => {
    const result = schema.parseExamScore(raw, expected);
    assert.equal(result.ok, false, `${label}: expected a validation error`);
    assert.match(result.error, pattern, label);
  };
  bad({ questionId: "other", criteria: [{ id: "content", marks: 5, max: 10 }] }, { questionId: "q", rubricId: "coem" }, /different question/, "wrong question");
  bad({ questionId: "q", rubricId: "theory-short", criteria: [{ id: "content", marks: 5, max: 10 }] }, { questionId: "q", rubricId: "coem" }, /different rubric/, "wrong rubric");
  bad({ questionId: "q", criteria: [] }, { questionId: "q", rubricId: "coem" }, /No criterion scores/, "no criteria");
  bad({ questionId: "q", criteria: [{ id: "content", marks: 11, max: 10 }] }, { questionId: "q", rubricId: "coem" }, /invalid marks/, "marks over max");
  bad({ questionId: "q", criteria: [{ id: "content", marks: 5, max: 10 }], total: 9 }, { questionId: "q", rubricId: "coem" }, /total does not match/, "bad total");
  const complete = [
    { id: "coem-content", marks: 8, max: 10, evidence: "Accurate" },
    { id: "coem-organisation", marks: 8, max: 10, evidence: "Ordered" },
    { id: "coem-expression", marks: 18, max: 20, evidence: "Precise" },
    { id: "coem-mechanical-accuracy", marks: 8, max: 10, evidence: "Clean" },
  ];
  bad({ questionId: "q", criteria: complete.slice(0, 3) }, { questionId: "q", rubricId: "coem" }, /Missing criterion scores/, "missing criterion");
  bad({ questionId: "q", criteria: complete.map((item, index) => index === 0 ? { ...item, max: 20 } : item) }, { questionId: "q", rubricId: "coem" }, /incorrect maximum/, "model max mismatch");
  const noMax = schema.parseExamScore({ questionId: "q", criteria: complete.map(item => ({ ...item, max: undefined })) }, { questionId: "q", rubricId: "coem" });
  assert.equal(noMax.ok, true, noMax.ok ? "" : noMax.error);
  assert.equal(noMax.score.max, 50);
});

check("builds a compact exam transcript and honours its limit", () => {
  const paper = okPaper(standardPaper(), { mode: "exam", examType: "standard", count: 3, pageCount: 2 }, "transcript paper");
  const text = examPaperTranscript(paper);
  assert.match(text, /^\[Test paper: Standard examination/);
  assert.match(text, /1\. \[mcq\/objective, 1 mark\] Question 1\? \.\.\. \(p\. 2\)/);
  assert.match(text, /Key: option 2 — Beta 1/);
  assert.match(text, /Key: coem/);
  assert.match(text, /Source: Phrase 3/);
  assert.ok(text.length <= 4000);
  assert.equal(examPaperTranscript(paper, 50).length, 50);
  assert.match(examPaperTranscript(paper, 50), /truncated/);
  assert.equal(examPaperTranscript(paper, 0), "");
});

check("keeps local rule data internally consistent", () => {
  assert.equal(patterns.examPatterns.version, patterns.EXAM_PATTERNS_VERSION);
  assert.equal(patterns.examPatterns.blueprints.quiz.minQuestions, 1);
  assert.equal(patterns.examPatterns.blueprints.quiz.maxQuestions, 30);
  assert.equal(patterns.examPatterns.blueprints["entrance-basic"].minQuestions, 5);
  assert.equal(patterns.examPatterns.blueprints["entrance-basic"].maxQuestions, 15);
  assert.equal(patterns.examPatterns.blueprints.standard.minQuestions, 2);
  assert.equal(patterns.examPatterns.blueprints.standard.maxQuestions, 30);
  assert.deepEqual(Object.keys(patterns.rubrics.coem.criteria.map(criterion => criterion.max)), ["0", "1", "2", "3"]);
  assert.deepEqual(patterns.rubrics.coem.criteria.map(criterion => criterion.max), [10, 10, 20, 10]);
  assert.equal(patterns.rubrics.coem.total, 50);
  assert.equal(patterns.rubrics.coem.criteria.find(criterion => criterion.id === "coem-organisation").subchecks[0].id, "coem-adherence");
  for (const id of patterns.rubricIds()) {
    const rubric = rubricFor(id);
    assert.equal(rubric.total, rubric.criteria.reduce((sum, criterion) => sum + criterion.max, 0), `${id} weights`);
    assert.deepEqual(rubric.weights, Object.fromEntries(rubric.criteria.map(criterion => [criterion.id, criterion.max])));
    for (const criterion of rubric.criteria) assert.equal(patterns.criterionLabels[criterion.id], criterion.label);
    assert.deepEqual(patterns.rubricCriteria(id).map(criterion => criterion.id), rubric.criteria.map(criterion => criterion.id));
  }
  assert.throws(() => rubricFor("unknown"), /Unknown rubric/);
  assert.equal(patterns.sectionsForKind("drawing"), "practical");
  assert.deepEqual(patterns.allowedKindsFor("exam", "basic"), ["mcq", "truefalse", "objective"]);
  assert.equal(isTestMode("quiz"), true);
  assert.equal(isTestMode("practice"), false);
  assert.equal(isExamType("basic"), true);
  assert.equal(isExamType("entrance"), false);
  assert.equal(isExamQuestionKind("essay"), true);
  assert.equal(isExamQuestionKind("flashcard"), false);
  assert.ok(patterns.questionStems.university.analyse.length > 0);
  assert.ok(patterns.questionStems.entrance.remember.length > 0);
  assert.ok(patterns.mcqRules.bannedPhrases.includes("all of the above"));
});

console.log(`PASS (${passed} exam generation contract checks)`);
