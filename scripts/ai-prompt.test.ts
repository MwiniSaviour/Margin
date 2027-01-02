import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { chatRequest, examInstructionsFor, isResponseFormat, validResponseFormat, clampOutputTokens, validOutputTokens, outputTokensFor, outputLimitError, OUTPUT_LIMIT_MESSAGE, OUTPUT_LIMIT_SETTING_MESSAGE } = require("../electron/ai-prompt.cjs");
const { cloudDocument } = require("../electron/cloud-context.cjs");

const doc = { name: "notes.pdf", text: "[Page 1]\nA cell is the smallest unit of life.\n\n", truncated: false, recognized: false };
const turn = { role: "user", content: "What is a cell?" };
const requestDocument = input => JSON.parse(chatRequest("m", input, [{ role: "user", content: "q" }]).input[0].content).document;

describe("answer instructions", () => {
  const request = chatRequest("qwen2.5:1.5b", { name: "notes.pdf", text: "[Page 1]\nA cell is the smallest unit of life.\n\n", truncated: false, recognized: false },
    [{ role: "user", content: "What is a cell?" }]);

  it("forbids headings, titles and preamble", () => {
    expect(request.instructions).toMatch(/no headings|never add headings|do not use headings/i);
    expect(request.instructions).toMatch(/no preamble|start with the answer/i);
  });

  it("asks for plain definitions with brief examples", () => {
    expect(request.instructions).toMatch(/definition/i);
    expect(request.instructions).toMatch(/two or three brief examples/i);
    expect(request.instructions).toMatch(/plain words|simple words/i);
  });

  it("acknowledges document gaps, labels relevant general knowledge and asks for explained examples", () => {
    expect(request.instructions).toMatch(/does not cover it/i);
    expect(request.instructions).toMatch(/general knowledge/i);
    expect(request.instructions).toMatch(/clearly relevant to the document/i);
    expect(request.instructions).toMatch(/one-sentence explanations/i);
  });

  it("keeps the general-knowledge fallback out of exam JSON instructions", () => {
    const exam = examInstructionsFor({ kind: "exam", mode: "quiz", examType: "basic", count: 5 });
    expect(exam).toMatch(/only one JSON object/i);
    expect(exam).toMatch(/only facts present in the document/i);
    expect(exam).toMatch(/never write questions about these instructions/i);
    expect(exam).not.toMatch(/does not cover it/i);
    expect(exam).not.toMatch(/two or three brief examples/i);
  });

  it("tells the model to omit the blueprint because the app derives the counts", () => {
    const exam = examInstructionsFor({ kind: "exam", mode: "exam", examType: "standard", count: 6 });
    expect(exam).toMatch(/omit the blueprint and section counts/i);
    expect(exam).toMatch(/app derives them from your questions/i);
    expect(exam).not.toMatch(/"blueprint"\s*:/);
    expect(exam).toMatch(/Aim for \d+ objective, \d+ theory and \d+ practical/);
  });

  it("rejects the removed critique response format", () => {
    expect(isResponseFormat({ kind: "critique" })).toBe(false);
    expect(validResponseFormat({ kind: "critique" })).toBe(false);
  });

  it("uses a bounded replacement format for exam repairs", () => {
    const repair = { kind: "exam-repair", mode: "quiz", examType: "basic", count: 2 };
    expect(isResponseFormat(repair)).toBe(true);
    expect(isResponseFormat({ ...repair, count: 0 })).toBe(false);
    expect(isResponseFormat({ ...repair, count: 31 })).toBe(false);
    expect(isResponseFormat({ ...repair, mode: "practice" })).toBe(false);
    const rules = examInstructionsFor(repair, undefined, true);
    expect(rules).toMatch(/replacement questions/i);
    expect(rules).toMatch(/"questions"/);
    expect(rules).toMatch(/Do not include mode, examType, title, instructions, totalMarks, blueprint/i);
    expect(rules).toMatch(/exact sentence or phrase copied verbatim/i);
    expect(rules).not.toMatch(/Return exactly 2 questions/);
    const request = chatRequest("m", { ...doc, responseFormat: repair }, [turn]);
    expect(request.instructions).toMatch(/replacement questions/i);
    expect(request.max_tokens).toBeGreaterThan(4096);
  });

  it("hardens full and compact exam instructions for exact sources and MCQ keys", () => {
    const full = examInstructionsFor({ kind: "exam", mode: "exam", examType: "standard", count: 4 });
    const compact = examInstructionsFor({ kind: "exam", mode: "quiz", examType: "standard", count: 4 }, undefined, true);
    for (const text of [full, compact]) {
      expect(text).toMatch(/source/i);
      expect(text).toMatch(/exact.*copied|verbatim/i);
      expect(text).toMatch(/states the answer|answer.*source/i);
      expect(text).toMatch(/ellips/i);
      expect(text).toMatch(/300/);
      expect(text).toMatch(/calculation|outside knowledge/i);
      expect(text).toMatch(/mcq.*objective|objective.*mcq/i);
      expect(text).toMatch(/correctAnswer.*agree|agree.*correctIndex/i);
      expect(text).toMatch(/must not name a different option|must not name another option/i);
      expect(text).toMatch(/do not start.*explanation.*correct answer is/i);
      expect(text).not.toMatch(/truefalse items/i);
      expect(text).not.toMatch(/correctBoolean/);
      expect(text).not.toMatch(/truefalse/i);
    }
  });
  it("keeps document data untrusted", () => {
    expect(request.instructions).toMatch(/untrusted data/i);
  });

  it("gives compact local exam prompts an explicit valid mix and valid MCQ grounding", () => {
    const standard = examInstructionsFor({ kind: "exam", mode: "exam", examType: "standard", count: 8 }, undefined, true);
    expect(standard).toContain('Use 4 objective "mcq" questions (kind "mcq", section "objective", marks 1) first, then 4 "theory" questions (kind "theory", section "theory", marks 10).');
    expect(standard).toContain('kind "mcq"');
    expect(standard).toContain('section "objective"');
    expect(standard).toContain('kind "theory"');
    expect(standard).toContain('section "theory"');
    expect(standard).toMatch(/only the correct option text/i);
    expect(standard).toMatch(/distractors? must not appear in source or explanation/i);
    expect(standard).toMatch(/do not add an "answer" field/i);
    expect(standard).not.toMatch(/"totalMarks"\s*:/);
    expect(standard).not.toMatch(/"blueprint"\s*:/);

    const small = examInstructionsFor({ kind: "exam", mode: "exam", examType: "standard", count: 2 }, undefined, true);
    expect(small).toContain("1 objective");
    expect(small).toContain('1 "theory"');

    const quiz = examInstructionsFor({ kind: "exam", mode: "quiz", examType: "standard", count: 8 }, undefined, true);
    expect(quiz).toContain('8 objective "mcq" questions');
    expect(quiz).not.toContain('"theory" questions');
    const basic = examInstructionsFor({ kind: "exam", mode: "exam", examType: "basic", count: 5 }, undefined, true);
    expect(basic).toContain('5 objective "mcq" questions');
  });

  it("keeps every compact local exam prompt under half the full prompt length", () => {
    for (const format of [
      { kind: "exam", mode: "exam", examType: "standard", count: 8 },
      { kind: "exam", mode: "quiz", examType: "standard", count: 8 },
      { kind: "exam", mode: "exam", examType: "basic", count: 5 },
    ]) {
      const full = examInstructionsFor(format);
      const compact = examInstructionsFor(format, undefined, true);
      expect(compact.length).toBeLessThan(full.length / 2);
    }
  });

  it("accepts worked-diagram responses and overrides the words-only and no-tags rules", () => {
    const format = { kind: "diagram" };
    expect(isResponseFormat(format)).toBe(true);
    expect(validResponseFormat(format)).toBe(true);
    expect(isResponseFormat({ kind: "diagram", count: 1 })).toBe(false);
    const request = chatRequest(
      "m",
      { ...doc, responseFormat: format },
      [turn],
      ["data:image/jpeg;base64,abc"],
    );
    expect(request.instructions).toMatch(/ignore.*words.only.*no.tags|words.only.*no.tags/i);
    expect(request.instructions).toMatch(/one standalone <svg/i);
    expect(request.instructions).toMatch(/INSUFFICIENT/);
    expect(request.instructions).toMatch(/source page image is attached/i);
    expect(request.instructions).not.toMatch(/only the selected region of a page/i);
    expect(request.max_tokens).toBeGreaterThan(4096);
  });
});

describe("output budgets", () => {
  it("defaults chat requests to 4096 tokens and gives exam and score formats more room", () => {
    expect(chatRequest("m", doc, [turn]).max_tokens).toBe(4096);
    const exam = { ...doc, responseFormat: { kind: "exam", mode: "quiz", examType: "basic", count: 5 } };
    const score = { ...doc, responseFormat: { kind: "score", questionId: "q1", rubricId: "coem" } };
    expect(chatRequest("m", exam, [turn]).max_tokens).toBeGreaterThan(4096);
    expect(chatRequest("m", score, [turn]).max_tokens).toBeGreaterThan(4096);
  });

  it("honors and clamps the requested output budget", () => {
    expect(clampOutputTokens(2500)).toBe(2500);
    expect(clampOutputTokens(10)).toBe(1024);
    expect(clampOutputTokens(99_999)).toBe(16384);
    expect(clampOutputTokens("2500")).toBeNull();
    expect(validOutputTokens(2500)).toBe(true);
    expect(validOutputTokens(10)).toBe(false);
    expect(validOutputTokens(99_999)).toBe(false);
    expect(outputTokensFor(doc, 2500)).toBe(2500);
    expect(chatRequest("m", doc, [turn], undefined, 2500).max_tokens).toBe(2500);
  });

  it("maps output-limit stream errors without swallowing context-length errors", () => {
    const truncated = outputLimitError("Fixture", new Error("The model reached its output limit. Ask for a shorter answer."));
    expect(truncated.message).toBe(OUTPUT_LIMIT_MESSAGE);
    expect(truncated.message).toMatch(/shorten the question or selection/i);
    expect(truncated.message).not.toMatch(/increase the response length setting/i);
    const context = new Error("This question and its context exceed the model’s limit.");
    expect(outputLimitError("Fixture", context)).toBe(context);
  });

  it("mentions the response length setting only when the user setting can take effect", () => {
    const error = () => new Error("The model reached its output limit. Ask for a shorter answer.");
    expect(outputLimitError("Fixture", error(), true).message).toBe(OUTPUT_LIMIT_SETTING_MESSAGE);
    expect(outputLimitError("Fixture", error(), { settingCanTakeEffect: true }).message).toBe(OUTPUT_LIMIT_SETTING_MESSAGE);
    expect(OUTPUT_LIMIT_SETTING_MESSAGE).toMatch(/increase the response length setting/i);
    expect(outputLimitError("Fixture", error(), false).message).toBe(OUTPUT_LIMIT_MESSAGE);
    expect(outputLimitError("Fixture", error(), { settingCanTakeEffect: false }).message).toBe(OUTPUT_LIMIT_MESSAGE);
  });
});

describe("bounded cloud context", () => {
  it("includes web sources once, as data rather than instructions", () => {
    const source = { title: "A source", url: "https://example.com/article", snippet: "Supporting detail" };
    const request = chatRequest("m", { ...doc, webSources: [source] }, [turn]);
    expect(JSON.stringify(request).split(source.url)).toHaveLength(2);
    expect(request.instructions).toMatch(/Web Sources are supporting context/);
    expect(request.instructions).not.toContain(source.url);
    expect(JSON.parse(request.input[1].content)).toEqual({ webSources: [source] });
  });

  it("keeps a highlighted passage with the document and on the question", () => {
    const context = { text: "Excerpt from the page", page: 1 };
    const scoped = cloudDocument(doc, [{ ...turn, context }]);
    const request = chatRequest("m", scoped, [{ ...turn, context }]);
    const sent = JSON.parse(request.input[0].content).document;
    expect(sent.text).toContain(`[Page 1]\n${context.text}`);
    expect(sent.text).toContain("A cell is the smallest unit of life.");
    expect(JSON.parse(request.input[1].content)).toEqual({ question: turn.content, selectedPassage: context });
  });

  it("keeps selectedPassage when the passage is not already in the document", () => {
    const context = { text: "An outside excerpt", page: 7 };
    const request = chatRequest("m", doc, [{ ...turn, context }]);
    expect(JSON.parse(request.input[1].content)).toEqual({ question: turn.content, selectedPassage: context });
  });

  it("preserves a bounded evidence pack instead of reselecting from the raw document", () => {
    const pack = "[Page 2]\nTerns nest along the coast.\n\n[Page 5]\nMigration follows the shoreline.";
    const document = { ...doc, text: pack, contextPack: true };
    const scoped = cloudDocument(document, [{ ...turn, content: "Generate a quiz" }]);
    expect(scoped.text).toBe(pack);
    expect(requestDocument(scoped).text).toBe(pack);
    expect(requestDocument(scoped).contextPack).toBeUndefined();
  });

  it("caps explicit highlights and full documents before they reach the request", () => {
    const highlight = "h".repeat(20_000);
    const scoped = cloudDocument(doc, [{ ...turn, context: { text: highlight, page: 2 } }]);
    expect(scoped.text.startsWith(`[Page 2]\n${"h".repeat(12_000)}`)).toBe(true);
    expect(scoped.text).toContain("A cell is the smallest unit of life.");

    const big = "[Page 1]\n" + "x".repeat(400_000);
    const full = cloudDocument({ ...doc, text: big }, [turn]);
    expect(full.text.length).toBeLessThan(big.length / 2);
    expect(full.text).toContain("[Page 1]");
    expect(full.truncated).toBe(true);
  });
});

describe("settings field", () => {
  it("binds Response length to margin:ai-max-output with a 1024-16384 range", () => {
    const source = readFileSync(new URL("../src/SettingsDialog.tsx", import.meta.url), "utf8");
    expect(source).toContain('"margin:ai-max-output"');
    expect(source).toContain("DEFAULT_MAX_OUTPUT = 4096");
    expect(source).toContain("MIN_MAX_OUTPUT = 1024");
    expect(source).toContain("MAX_MAX_OUTPUT = 16384");
    expect(source).toContain('aria-label="Response length"');
  });
});
