import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const ai = require("../electron/ai.cjs");
const prompt = require("../electron/ai-prompt.cjs");
const gemini = require("../electron/gemini.cjs");
const completions = require("../electron/chat-completions.cjs");
const local = require("../electron/local-runtime.cjs");

const doc = { name: "notes.pdf", text: "[Page 1]\nA plant cell has a cell wall.\n\n", truncated: false, recognized: false };
const image = "data:image/png;base64,QUJD";
const other = "data:image/jpeg;base64,REVG";

const ndjsonReply = (text = "{\"score\":0}") => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ message: { role: "assistant", content: text }, done: false })}\n${JSON.stringify({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" })}\n`));
    controller.close();
  },
}), { headers: { "Content-Type": "application/x-ndjson" } });
const sseReply = (text = "ok") => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(text)}},"finish_reason":"stop"}]}\n\n`));
    controller.close();
  },
}), { headers: { "Content-Type": "text/event-stream" } });

describe("multi-image scoring prompts", () => {
  it("accepts an optional boolean labelsRequired on score formats only", () => {
    const score = { kind: "score", questionId: "q1", rubricId: "drawing-biology" };
    expect(prompt.isResponseFormat(score)).toBe(true);
    expect(prompt.isResponseFormat({ ...score, labelsRequired: true })).toBe(true);
    expect(prompt.isResponseFormat({ ...score, labelsRequired: false })).toBe(true);
    expect(prompt.isResponseFormat({ ...score, labelsRequired: "no" })).toBe(false);
    expect(prompt.isResponseFormat({ ...score, labelsRequired: true, extra: 1 })).toBe(false);
  });

  it("attaches every image to the latest user turn and keeps chat's selected-region wording", () => {
    const turns = [{ role: "user", content: "First" }, { role: "assistant", content: "Reply" }, { role: "user", content: "Latest" }];
    const request = prompt.chatRequest("m", doc, turns, [image, other]);
    expect(request.input[1].content).toBe("First");
    expect(request.input.at(-1).content).toEqual([
      { type: "text", text: "Latest" },
      { type: "image_url", image_url: { url: image } },
      { type: "image_url", image_url: { url: other } },
    ]);
    expect(request.instructions).toMatch(/only the selected region of a page/i);

    const single = prompt.chatRequest("m", doc, [{ role: "user", content: "Latest" }], image);
    expect(single.input.at(-1).content).toEqual([
      { type: "text", text: "Latest" },
      { type: "image_url", image_url: { url: image } },
    ]);
  });

  it("sends both the learner drawing and source page to score requests", () => {
    const score = { kind: "score", questionId: "q1", rubricId: "drawing-biology", labelsRequired: true };
    const request = prompt.chatRequest("m", { ...doc, responseFormat: score }, [{ role: "user", content: "Mark this." }], [image, other]);
    expect(request.input.at(-1).content).toHaveLength(3);
    expect(request.instructions).toMatch(/untrusted data/i);
    expect(request.instructions).toMatch(/learner's drawing/i);
    expect(request.instructions).toMatch(/source page/i);
    expect(request.instructions).toMatch(/not only the typed notes/i);
    expect(request.instructions).not.toMatch(/only the selected region of a page/i);
  });

  it("filters label-only drawing criteria and teaches label and alternative-drawing marking", () => {
    const biology = prompt.examInstructionsFor({ kind: "score", questionId: "q1", rubricId: "drawing-biology", labelsRequired: false });
    expect(biology).toContain("Applicable total: 15.");
    expect(biology).not.toContain("bio-labels");
    expect(biology).toContain("bio-resemblance");
    expect(biology).toMatch(/labels are not required/i);
    expect(biology).toMatch(/do not score labels/i);
    expect(biology).toMatch(/different valid depiction/i);
    expect(biology).toMatch(/Do not reward artistic shading; accuracy and convention matter\./);

    const general = prompt.examInstructionsFor({ kind: "score", questionId: "q2", rubricId: "drawing-general", labelsRequired: false });
    expect(general).toContain("Applicable total: 16.");
    expect(general).not.toContain("general-labels");

    const technical = prompt.examInstructionsFor({ kind: "score", questionId: "q3", rubricId: "drawing-technical", labelsRequired: false });
    expect(technical).toContain("Applicable total: 20.");
    expect(technical).toContain("tech-presentation");
    expect(technical).toMatch(/labels are not required/i);

    const required = prompt.examInstructionsFor({ kind: "score", questionId: "q4", rubricId: "drawing-biology", labelsRequired: true });
    expect(required).toContain("Applicable total: 20.");
    expect(required).toContain("bio-labels");
    expect(required).toMatch(/labels are required/i);
    expect(required).toMatch(/equivalent wording/i);
    expect(required).toMatch(/source page/i);
    expect(required).toMatch(/incorrect or irrelevant labels earn no label marks/i);
  });

  it("requires generated and repaired drawing questions to set labelsRequired without listing components", () => {
    const generated = prompt.examInstructionsFor({ kind: "exam", mode: "exam", examType: "standard", count: 8 });
    expect(generated).toMatch(/labelsRequired/);
    expect(generated).toMatch(/state plainly whether labels are required/i);
    expect(generated).toMatch(/never list the required parts or components/i);

    const repaired = prompt.examInstructionsFor({ kind: "exam-repair", mode: "exam", examType: "standard", count: 2 });
    expect(repaired).toMatch(/labelsRequired/);
    expect(repaired).toMatch(/state plainly whether labels are required/i);
    expect(repaired).toMatch(/never list the required parts or components/i);
  });
});

describe("multi-image transport support", () => {
  const request = (overrides: Record<string, unknown> = {}) => ({
    id: "answer-1", provider: "gemini", model: "gemini-2.5-flash", document: doc,
    messages: [{ role: "user", content: "Mark this." }], ...overrides,
  });

  it("accepts several bounded images and rejects invalid lists", () => {
    expect(ai.canAskWithImage("gemini")).toBe(true);
    expect(ai.canAskWithImage("openrouter")).toBe(true);
    expect(ai.canAskWithImage("custom")).toBe(true);
    expect(ai.canAskWithImage("local")).toBe(true);
    expect(ai.canAskWithImage("bundled")).toBe(true);
    expect(ai.canAskWithImage("chatgpt")).toBe(false);
    expect(ai.canAskWithImage("claude")).toBe(false);
    expect(ai.canAskWithImage("agy")).toBe(false);

    expect(ai.validRequest(request({ images: [image, other] }))).toBe(true);
    expect(ai.validRequest(request({ image, images: [other, other, other] }))).toBe(true);
    expect(ai.validRequest(request({ image, images: [other, other, other, other] }))).toBe(false);
    expect(ai.validRequest(request({ images: [] }))).toBe(false);
    expect(ai.validRequest(request({ images: "not-a-list" }))).toBe(false);
    expect(ai.validRequest(request({ images: ["https://example.test/page.png"] }))).toBe(false);
    expect(ai.validRequest(request({ images: [image, "data:image/png;base64,"] }))).toBe(false);
    expect(ai.validRequest(request({ images: [image, image, image, image, image] }))).toBe(false);
  });

  it("builds Gemini contents with every image in the latest user turn", () => {
    const contents = gemini.buildContents([{ role: "user", content: "Mark this." }], [image, other]);
    const parts = contents.at(-1).parts;
    expect(parts).toHaveLength(3);
    expect(parts.filter(part => part.inlineData).map(part => part.inlineData.mimeType)).toEqual(["image/png", "image/jpeg"]);
    expect(parts[0].text).toBe("Mark this.");
  });

  it("maps image rejection to a vision-capable model failure", () => {
    const error = completions.providerError("OpenRouter", 404, { message: "No endpoints found that support image input" }, { image: true });
    expect(error.code).toBe("IMAGE_UNSUPPORTED");
    expect(error.message).toMatch(/cannot inspect images/i);
    expect(error.message).toMatch(/vision-capable/i);
  });

  it("skips base64 length when estimating local prompt tokens and adds a fixed image cost", () => {
    const huge = "data:image/png;base64," + "A".repeat(2_000_000);
    const without = local.estimateTokens([{ role: "user", content: "Mark this." }]);
    const withHuge = local.estimateTokens([{ role: "user", content: "Mark this." }, { role: "user", content: [{ type: "text", text: "Mark" }, { type: "image_url", image_url: { url: huge } }] }]);
    const withSmall = local.estimateTokens([{ role: "user", content: "Mark this." }, { role: "user", content: [{ type: "text", text: "Mark" }, { type: "image_url", image_url: { url: image } }] }]);
    expect(withHuge).toBe(withSmall);
    expect(withHuge).toBeGreaterThan(without + 1000);

    const planned = local.planLocalRequest("qwen2.5-vl:7b", doc, [{ role: "user", content: "Mark this." }], 4096, 1024, [huge]);
    const plain = local.planLocalRequest("qwen2.5-vl:7b", doc, [{ role: "user", content: "Mark this." }], 4096, 1024);
    expect(planned.fits).toBe(true);
    expect(planned.promptTokens).toBeGreaterThan(plain.promptTokens + 1000);
    expect(planned.promptTokens).toBeLessThan(plain.promptTokens + 6000);
  });

  it("sends images to Ollama as native base64 fields", async () => {
    const fetch = vi.fn(async () => ndjsonReply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "qwen3-vl:4b", document: doc,
      messages: [{ role: "user", content: "Mark this." }], images: [image, other] }, () => {});
    const body = JSON.parse(String(fetch.mock.calls[0][1].body));
    const last = body.messages.at(-1);
    expect(last.content).toBe("Mark this.");
    expect(last.images).toEqual(["QUJD", "REVG"]);
    expect(JSON.stringify(last)).not.toContain("data:image");
  });

  it("sends images to llama-server as OpenAI-style content parts", async () => {
    const fetch = vi.fn(async () => sseReply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "llama-server", baseUrl: "http://127.0.0.1:8080" }] });
    await runtime.ask({ baseUrl: "http://127.0.0.1:8080", model: "qwen2.5-vl:7b", document: doc,
      messages: [{ role: "user", content: "Mark this." }], images: [image, other] }, () => {});
    const body = JSON.parse(String(fetch.mock.calls[0][1].body));
    expect(body.messages.at(-1).content).toEqual([
      { type: "text", text: "Mark this." },
      { type: "image_url", image_url: { url: image } },
      { type: "image_url", image_url: { url: other } },
    ]);
  });

  it("reports an unsupported local vision model instead of grading without images", async () => {
    const fetch = vi.fn(async () => new Response("this model does not support image input", { status: 400 }));
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const failure = runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "qwen3:4b", document: doc,
      messages: [{ role: "user", content: "Mark this." }], images: [image] }, () => {});
    await expect(failure).rejects.toMatchObject({ code: "IMAGE_UNSUPPORTED", message: expect.stringMatching(/cannot inspect images/i) });
  });
});

describe("structured provider failures", () => {
  it("classifies provider errors with stable codes instead of message matching", () => {
    expect(completions.providerError("Provider", 401, { message: "nope" }).code).toBe("PROVIDER_AUTH");
    expect(completions.providerError("Provider", 403, { message: "nope" }).code).toBe("PROVIDER_AUTH");
    expect(completions.providerError("Provider", 402, { message: "credit" }).code).toBe("PROVIDER_CONFIG");
    expect(completions.providerError("Provider", 429, { message: "slow" }).code).toBe("PROVIDER_TRANSIENT");
    expect(completions.providerError("Provider", 413, { message: "too big" }).code).toBe("PROVIDER_INPUT_TOO_LARGE");
    expect(completions.providerError("Provider", 404, { message: "missing" }).code).toBe("PROVIDER_CONFIG");
    expect(completions.providerError("Provider", 503, { message: "busy" }).code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("classifies local runtime HTTP, network, and completed-response failures", async () => {
    const ask = (fetch: ReturnType<typeof vi.fn>, overrides: Record<string, unknown> = {}) =>
      local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] })
        .ask({ baseUrl: "http://127.0.0.1:11434", model: "qwen3-vl:4b", document: doc,
          messages: [{ role: "user", content: "Mark this." }], ...overrides }, () => {});
    for (const [status, detail, code] of [[401, "unauthorized", "PROVIDER_AUTH"], [404, "model 'qwen3-vl:4b' not found", "MODEL_NOT_FOUND"],
      [503, "busy", "PROVIDER_UNAVAILABLE"], [500, "failed", "PROVIDER_TRANSIENT"], [400, "input length exceeds context", "PROVIDER_INPUT_TOO_LARGE"]]) {
      await expect(ask(vi.fn(async () => new Response(detail, { status })))).rejects.toMatchObject({ code });
    }
    await expect(ask(vi.fn(async () => { throw new TypeError("fetch failed"); }))).rejects.toMatchObject({ code: "LOCAL_TRANSIENT" });
    const truncated = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ message: { content: "{\"score\":" }, done: false })}\n${JSON.stringify({ done: true, done_reason: "length" })}\n`));
        controller.close();
      },
    }));
    await expect(ask(vi.fn(async () => truncated))).rejects.toMatchObject({ code: "MODEL_UNREADABLE" });
  });

  it("keeps output-limit failures identifiable as unreadable models", () => {
    const error = prompt.outputLimitError("Provider", new Error("The model reached its output limit."));
    expect(error.code).toBe("MODEL_UNREADABLE");
  });
});
