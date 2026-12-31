import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const ai = require("../electron/ai.cjs");
const speech = require("../electron/speech.cjs");
const catalog = require("../electron/model-catalog.cjs");
const downloader = require("../electron/runtime-download.cjs");
const local = require("../electron/local-runtime.cjs");
const runtimeManager = require("../electron/runtime-manager.cjs");
const promptBuilder = require("../electron/ai-prompt.cjs");

const ndjsonReply = (text = "ok") => new Response(new ReadableStream({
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
}));

const request = (overrides: Record<string, unknown> = {}) => ({
  id: "answer-1",
  provider: "local",
  model: "qwen3:1.7b",
  baseUrl: "http://127.0.0.1:11434",
  document: { name: "notes.pdf", text: "[Page 1]\nHello.\n\n", truncated: false, recognized: false },
  messages: [{ role: "user", content: "What is this about?" }],
  ...overrides,
});

describe("local provider requests", () => {
  it("accepts a local request with a loopback endpoint", () => {
    expect(ai.validRequest(request())).toBe(true);
  });

  it("rejects a local request without a model", () => {
    expect(ai.validRequest(request({ model: "" }))).toBe(false);
  });

  it("rejects a local request without a loopback endpoint", () => {
    expect(ai.validRequest(request({ baseUrl: "https://example.com" }))).toBe(false);
  });

  it("accepts a bounded response length and rejects values outside the setting range", () => {
    expect(ai.validRequest(request({ maxOutputTokens: 2500 }))).toBe(true);
    expect(ai.validRequest(request({ maxOutputTokens: 10 }))).toBe(false);
    expect(ai.validRequest(request({ maxOutputTokens: 99_999 }))).toBe(false);
    expect(ai.validRequest(request({ maxOutputTokens: "2500" }))).toBe(false);
  });
});

describe("cloud provider model validation", () => {
  const cloud = (provider: string, model: string) => request({ provider, model, baseUrl: undefined });

  it("requires a non-empty model for gemini, openrouter and custom", () => {
    for (const provider of ["gemini", "openrouter", "custom"]) {
      expect(ai.validRequest(cloud(provider, ""))).toBe(false);
      expect(ai.validRequest(cloud(provider, "   "))).toBe(false);
      expect(ai.validRequest(cloud(provider, "fixture/model"))).toBe(true);
    }
  });

  it("still allows the providers whose model is optional", () => {
    for (const provider of ["chatgpt", "agy", "claude", "bundled"]) {
      expect(ai.validRequest(cloud(provider, ""))).toBe(true);
    }
  });
});

describe("ask notices", () => {
  const source = readFileSync(new URL("../electron/ai.cjs", import.meta.url), "utf8");

  it("does not send a preparing notice for every ask", () => {
    expect(source).not.toContain("Preparing context");
  });

  it("keeps notices for genuine transient events", () => {
    expect(source).toContain("Native web search is only available with Gemini");
  });

  it("unloads tracked local models when the app quits", () => {
    expect(source).toContain("void local.unloadAll()");
  });
});

describe("local output budget", () => {
  const reply = ndjsonReply;

  it("sends the default and requested max_tokens in the local request body", async () => {
    const fetch = vi.fn(async () => reply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const base = { baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b",
      document: { name: "n.pdf", text: "[Page 1]\ntext", truncated: false, recognized: false },
      messages: [{ role: "user", content: "question" }] };
    const signal = new AbortController().signal;
    await runtime.ask(base, () => {}, signal);
    expect(JSON.parse(fetch.mock.calls[0][1].body).options.num_predict).toBeGreaterThan(0);
    expect(fetch.mock.calls[0][0]).toBe("http://127.0.0.1:11434/api/chat");
    await runtime.ask({ ...base, maxOutputTokens: 2500 }, () => {}, signal);
    expect(JSON.parse(fetch.mock.calls[1][1].body).options.num_predict).toBeLessThanOrEqual(2500);
  });

  it("keeps the active model resident after a vision answer", async () => {
    const fetch = vi.fn(async () => sseReply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await runtime.describe({ baseUrl: "http://127.0.0.1:11434", model: "vlm", image: "data:image/jpeg;base64,QUJD" },
      () => {}, new AbortController().signal);
    expect(fetch.mock.calls.some(call => String(call[0]).endsWith("/api/generate"))).toBe(false);
  });

  it("keeps the bundled runtime idle for longer than a single answer", () => {
    expect(runtimeManager.DEFAULT_IDLE).toBeGreaterThanOrEqual(30 * 60_000);
  });
});

describe("bundled model contexts", () => {
  it("sizes each model's context window for its tier", () => {
    expect(catalog.modelById("qwen3-1.7b-q4")?.contextTokens).toBe(8192);
    expect(catalog.modelById("qwen3-4b-q4")?.contextTokens).toBe(12288);
    expect(catalog.modelById("qwen3-8b-q4")?.contextTokens).toBe(16384);
  });
});

describe("local context budgets", () => {
  const reply = ndjsonReply;
  const sentence = "Photosynthesis converts sunlight into chemical energy inside chloroplasts. ";
  const document = {
    name: "two-pages.pdf", truncated: false, recognized: false,
    text: `[Page 1]\n${sentence.repeat(40)}\n\n[Page 2]\n${sentence.repeat(40)}\n\n`,
  };
  const ask = (runtime: ReturnType<typeof local.createLocalRuntime>, overrides: Record<string, unknown> = {}) =>
    runtime.ask({
      baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b", document,
      messages: [{ role: "user", content: "Generate an exam" }], ...overrides,
    }, () => {}, new AbortController().signal);

  it("sizes an exam answer from the real prompt and keeps every page", async () => {
    const fetch = vi.fn(async () => reply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await ask(runtime, {
      contextTokens: 8192, maxOutputTokens: 4096,
      document: { ...document, responseFormat: { kind: "exam", mode: "exam", examType: "standard", count: 6 } },
    });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.options.num_ctx).toBe(8192);
    expect(body.options.num_predict).toBeGreaterThan(Math.floor(8192 / 3));
    expect(body.options.num_predict).toBeLessThanOrEqual(4096);
    expect(local.estimateTokens(body.messages) + body.options.num_predict).toBeLessThanOrEqual(8192 - 100);
    const text = JSON.parse(body.messages[1].content).document.text;
    expect(text).toContain("[Page 1]");
    expect(text).toContain("[Page 2]");
  });

  it("shrinks an oversized selection instead of cutting the answer first", async () => {
    const fetch = vi.fn(async () => reply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await ask(runtime, {
      contextTokens: 4096, maxOutputTokens: 4096,
      messages: [{ role: "user", content: "Explain this", context: { page: 1, text: "x".repeat(50_000) } }],
    });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    const text = JSON.parse(body.messages[1].content).document.text;
    expect(text.length).toBeLessThan(50_000);
    expect(body.options.num_predict).toBeGreaterThanOrEqual(1024);
    expect(local.estimateTokens(body.messages) + body.options.num_predict).toBeLessThanOrEqual(4096);
  });

  it("uses compact exam instructions so papers fit a small runtime context", () => {
    const format = { kind: "exam", mode: "exam", examType: "standard", count: 3 };
    const document = { name: "notes.pdf", text: "[Page 1]\nHello.\n\n", truncated: false, recognized: false, responseFormat: format };
    const planned = local.planLocalRequest("m", document, [{ role: "user", content: "Generate" }], 2048, 4096);
    expect(planned.fits).toBe(true);
    expect(planned.promptTokens + planned.max_tokens).toBeLessThanOrEqual(planned.contextTokens);
    expect(planned.messages[0].content).toContain("Return only one JSON paper object");
  });

  it("uses a compact exam prompt with clue guidance for local models", () => {
    const format = { kind: "exam", mode: "standard", examType: "standard", count: 3 };
    const full = promptBuilder.examInstructionsFor(format);
    const compact = promptBuilder.examInstructionsFor(format, undefined, true);
    expect(compact.length).toBeLessThan(full.length / 2);
    expect(compact).toContain("hint");
    expect(compact).toContain("without the answer");
  });

  it("turns an exceed-context response into actionable guidance", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { code: 400, type: "exceed_context_size_error", message: "request exceeds the available context size" } }), { status: 400 }));
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await expect(ask(runtime, { contextTokens: 2048, maxOutputTokens: 1024 })).rejects.toThrow(/larger than this model's context window/);
  });
});

describe("local passage and page text", () => {
  const reply = ndjsonReply;
  const document = {
    name: "pages.pdf", truncated: false, recognized: false,
    text: "[Page 1]\nAlpha matter.\n\n[Page 2]\nBeta matter.\n\n",
  };
  const runtimeWith = (fetch: ReturnType<typeof vi.fn>) => local.createLocalRuntime({
    fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }],
  });
  const ask = (runtime: ReturnType<typeof local.createLocalRuntime>, messages: Record<string, unknown>[]) =>
    runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b", document, messages },
      () => {}, new AbortController().signal);

  it("prepends a selected passage to the page text instead of replacing the document", async () => {
    const fetch = vi.fn(async () => reply());
    await ask(runtimeWith(fetch), [
      { role: "user", content: "Alpha?", context: { page: 1, text: "Highlighted alpha." } },
    ]);
    const text = JSON.parse(JSON.parse(fetch.mock.calls[0][1].body).messages[1].content).document.text;
    expect(text.indexOf("Highlighted alpha.")).toBeLessThan(text.indexOf("Alpha matter."));
    expect(text).toContain("[Page 2]\nBeta matter.");
  });

  it("falls back to page text for an empty selection", async () => {
    const fetch = vi.fn(async () => reply());
    await ask(runtimeWith(fetch), [
      { role: "user", content: "Beta?", context: { page: 1, text: "   " } },
    ]);
    const text = JSON.parse(JSON.parse(fetch.mock.calls[0][1].body).messages[1].content).document.text;
    expect(text).toContain("Beta matter.");
    expect(text).not.toMatch(/^\[Page 1\]\n\s*$/m);
  });

  it("only marks the passage as included when it has text", async () => {
    const selected = (text: string) => ({ role: "user", content: "Alpha?", context: { page: 1, text } });
    expect(local.localDocument(document, [selected("Highlighted alpha.")], 10_000).passageIncluded).toBe(true);
    expect(local.localDocument(document, [selected("  ")], 10_000).passageIncluded).toBeUndefined();

    const included = vi.fn(async () => reply());
    await ask(runtimeWith(included), [selected("Highlighted alpha.")]);
    const empty = vi.fn(async () => reply());
    await ask(runtimeWith(empty), [selected("  ")]);
    expect(JSON.parse(included.mock.calls[0][1].body).messages[2].content).toBe("Alpha?");
    expect(JSON.parse(empty.mock.calls[0][1].body).messages[2].content).toContain("selectedPassage");
  });

  it("bounds an evidence pack to the local budget", () => {
    const pack = "[Page 2]\nTerns nest along the coast.\n\n[Page 5]\nMigration follows the shoreline.";
    const selected = { role: "user" as const, content: "Generate a quiz", context: { page: 2, text: "Terns" } };
    const scoped = local.localDocument({ ...document, text: pack, contextPack: true }, [selected], 40);
    expect(scoped.text.length).toBeLessThanOrEqual(40);
    expect(scoped.text).toContain("[Page 2]");
    expect(scoped.truncated).toBe(true);
    expect(scoped.localCompact).toBe(true);
    expect(scoped.passageIncluded).toBeUndefined();
  });

  it("retains text that appears before the first page marker", () => {
    expect(local.pageBlocks("Front matter\n[Page 1]\nBody text\n\n[Page 2]\nMore text"))
      .toEqual([{ page: 1, text: "Front matter\nBody text" }, { page: 2, text: "More text" }]);
  });
});

describe("local context planning", () => {
  const reply = ndjsonReply;
  const document = {
    name: "notes.pdf", truncated: false, recognized: false,
    text: "[Page 1]\nPhotosynthesis converts sunlight into chemical energy.\n\n",
  };
  const ask = (fetch: ReturnType<typeof vi.fn>, overrides: Record<string, unknown> = {}) => {
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    return runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b", document,
      messages: [{ role: "user", content: "Explain photosynthesis" }], ...overrides },
    () => {}, new AbortController().signal);
  };

  it("keeps the requested output budget when the prompt fits and matches the runtime context", async () => {
    const fetch = vi.fn(async () => reply());
    await ask(fetch, { contextTokens: 8192, maxOutputTokens: 4096 });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.options.num_predict).toBe(4096);
    expect(body.options.num_ctx).toBe(8192);
  });

  it("shrinks old history before cutting the output budget", async () => {
    const fetch = vi.fn(async () => reply());
    const history = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 ? "assistant" : "user", content: `Background ${index} ` .repeat(400),
    }));
    await ask(fetch, { contextTokens: 2048, maxOutputTokens: 1024,
      messages: [...history, { role: "user", content: "Now answer" }] });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.messages.length).toBeLessThan(history.length + 2);
    expect(body.options.num_predict).toBeGreaterThanOrEqual(1024);
  });

  it("bounds prompt plus output inside the context instead of truncating the answer first", async () => {
    const fetch = vi.fn(async () => reply());
    const long = { ...document, text: "[Page 1]\n" + "Photosynthesis converts sunlight. ".repeat(10_000) };
    await ask(fetch, { contextTokens: 4096, maxOutputTokens: 4096, document: long });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.options.num_predict).toBeGreaterThanOrEqual(1024);
    expect(local.estimateTokens(body.messages) + body.options.num_predict).toBeLessThanOrEqual(4096);
    expect(JSON.parse(body.messages[1].content).document.text.length).toBeLessThan(long.text.length);
  });

  it("fits an evidence pack into a small local context instead of failing", async () => {
    const fetch = vi.fn(async () => reply());
    const pack = "[Page 2]\n" + "Terns nest along the coast. ".repeat(700);
    await ask(fetch, { contextTokens: 4096, maxOutputTokens: 4096,
      document: { ...document, text: pack, contextPack: true } });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.messages[0].content).toContain("offline reading assistant");
    expect(local.estimateTokens(body.messages) + body.options.num_predict).toBeLessThanOrEqual(4096);
    expect(JSON.parse(body.messages[1].content).document.text.length).toBeLessThan(pack.length);
  });

  it("unloads tracked Ollama models when asked", async () => {
    const fetch = vi.fn(async () => reply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:1.5b", document,
      messages: [{ role: "user", content: "Explain" }] }, () => {}, new AbortController().signal);
    await runtime.unloadAll();
    const unload = fetch.mock.calls.find((call: unknown[]) => JSON.parse(String(call[1].body)).keep_alive === 0);
    expect(unload).toBeTruthy();
  });

  it("reports Ollama model context length for local model choices", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (String(url).endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "qwen2.5:1.5b", size: 1_000_000 }] }));
      if (String(url).includes("/api/show")) return new Response(JSON.stringify({ modelinfo: { "llama.context_length": 32768 } }));
      return reply();
    });
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const statuses = await runtime.status();
    expect(statuses[0].models[0].contextTokens).toBe(32768);
  });

  it("does not send a context option to a non-Ollama runtime", async () => {
    const fetch = vi.fn(async () => sseReply());
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "llama-server", baseUrl: "http://127.0.0.1:8080" }] });
    await runtime.ask({ baseUrl: "http://127.0.0.1:8080", model: "qwen3-1.7b-q4", document,
      messages: [{ role: "user", content: "Explain photosynthesis" }], contextTokens: 8192 },
    () => {}, new AbortController().signal);
    expect(JSON.parse(fetch.mock.calls[0][1].body).options).toBeUndefined();
  });
});

describe("vision requests", () => {
  const vision = (overrides: Record<string, unknown> = {}) => ({
    baseUrl: "http://127.0.0.1:8080", model: "SmolVLM2-500M", bytes: 800_000_000,
    image: "data:image/jpeg;base64,QUJD", question: "Describe this page", ...overrides,
  });

  it("accepts an image request to a loopback endpoint", () => {
    expect(ai.validVisionRequest(vision())).toBe(true);
  });

  it("rejects an image request to a remote endpoint", () => {
    expect(ai.validVisionRequest(vision({ baseUrl: "https://example.com" }))).toBe(false);
  });

  it("rejects a request without an image", () => {
    expect(ai.validVisionRequest(vision({ image: "" }))).toBe(false);
  });
});

describe("offline status contract", () => {
  it("never exposes the runtime token and reports the download state", () => {
    const status = ai.publicOfflineStatus({
      totalRamBytes: 8 * 1024 ** 3,
      model: { id: "m", name: "M", sizeBytes: 10, contextTokens: 4096, license: "Apache-2.0" },
      status: { state: "missing", bytes: 0, partialBytes: 4, path: "m.gguf" },
      runtime: { state: "starting", baseUrl: "http://127.0.0.1:1234", token: "secret", modelPath: "m.gguf", error: "boom" },
    });
    expect(JSON.stringify(status)).not.toContain("secret");
    expect(status).toMatchObject({ installed: false, modelState: "missing", partialBytes: 4, runtimeError: "boom",
      runtime: { state: "starting", baseUrl: "http://127.0.0.1:1234", modelPath: "m.gguf", error: "boom" } });
  });

  it("reports a transient model state while a download is active", () => {
    const status = ai.publicOfflineStatus({
      totalRamBytes: 1, model: null, status: { state: "missing", partialBytes: 5 }, phase: "resuming",
    });
    expect(status).toMatchObject({ modelState: "resuming", partialBytes: 5, installed: false, runtimeError: "" });
  });

  it("uses the latest download error as the reported error", () => {
    const status = ai.publicOfflineStatus({
      totalRamBytes: 1, model: null, status: { state: "missing" }, phase: "error", error: "The download stalled.",
    });
    expect(status).toMatchObject({ modelState: "error", runtimeError: "The download stalled." });
  });

  it("adds a phase and an error to offline progress events", () => {
    expect(ai.offlineProgress("m", { at: 4, total: 10, phase: "resume", error: "reset" }))
      .toEqual({ id: "m", at: 4, total: 10, phase: "resume", error: "reset" });
    expect(ai.offlineProgress("m", { at: 1, total: 10 }))
      .toEqual({ id: "m", at: 1, total: 10, phase: "download" });
  });

  it("exposes the stored model selection without hiding the runtime", () => {
    const status = ai.publicOfflineStatus({
      totalRamBytes: 8 * 1024 ** 3,
      model: catalog.modelById("qwen3-4b-q4"),
      status: { state: "ready" },
      runtime: { state: "ready", baseUrl: "http://127.0.0.1:8080", token: "secret", modelPath: "m.gguf", error: "" },
      selectedModel: "qwen3-4b-q4",
    });
    expect(status.selectedModel).toBe("qwen3-4b-q4");
    expect(status.runtime.modelPath).toBe("m.gguf");
  });

  it("resolves the bundled token only for the bundled runtime address", () => {
    const runtime = { state: "ready", baseUrl: "http://127.0.0.1:1234", token: "secret", modelPath: "m.gguf", error: "" };
    expect(ai.runtimeTokenFor(runtime, "http://127.0.0.1:1234/v1/chat/completions")).toBe("secret");
    expect(ai.runtimeTokenFor(runtime, "http://127.0.0.1:9999")).toBe("");
  });
});

describe("offline runtime fallback", () => {
  const statuses = () => [
    { kind: "llama-server", baseUrl: "http://127.0.0.1:8080", ok: false, models: [], error: "missing" },
    { kind: "ollama", baseUrl: "http://127.0.0.1:11434", ok: true, models: [
      { id: "qwen3:1.7b", name: "qwen3:1.7b", bytes: 1, source: "ollama" },
      { id: "gemma3:4b", name: "gemma3:4b", bytes: 2, source: "ollama" },
    ] },
  ];

  it("uses a reachable Ollama endpoint when the bundled runtime is missing", () => {
    expect(ai.selectFallbackOllama(statuses(), "qwen3:1.7b"))
      .toEqual({ baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b" });
  });

  it("uses the first available Ollama model when the bundled model is absent", () => {
    expect(ai.selectFallbackOllama(statuses(), "unknown-model").model).toBe("qwen3:1.7b");
  });

  it("returns null when no Ollama endpoint is reachable", () => {
    expect(ai.selectFallbackOllama([statuses()[0], { ...statuses()[1], ok: false }], "qwen3:1.7b")).toBeNull();
  });

  it("surfaces the precise missing-runtime error through offline status", () => {
    const status = ai.publicOfflineStatus({
      totalRamBytes: 1, model: null, status: { state: "ready" }, phase: "error",
      error: "Built-in runtime is missing; reinstall Margin or switch to existing Ollama",
    });
    expect(status.runtimeError).toBe("Built-in runtime is missing; reinstall Margin or switch to existing Ollama");
  });
});

describe("offline runtime binary recovery", () => {
  const packaged = { path: "C:/app/resources/llama-server/win32-x64/margin-runtime.exe", source: "packaged" };
  const installed = { path: "C:/data/runtime/win32-x64/margin-runtime.exe", source: "downloaded" };

  it("uses the packaged binary without downloading when it is present", async () => {
    const resolve = vi.fn(() => packaged);
    const install = vi.fn();
    expect(await ai.resolveOfflineBinary({ resourcesPath: "C:/app/resources", userData: "C:/data", resolve, install }))
      .toEqual(packaged);
    expect(install).not.toHaveBeenCalled();
  });

  it("uses the userData copy when the packaged binary is gone", async () => {
    const userDataCopy = { path: "C:/data/runtime/win32-x64/margin-runtime.exe", source: "userData" };
    const resolve = vi.fn(() => userDataCopy);
    const install = vi.fn();
    expect(await ai.resolveOfflineBinary({ resourcesPath: "C:/app/resources", userData: "C:/data", resolve, install }))
      .toEqual(userDataCopy);
    expect(install).not.toHaveBeenCalled();
  });

  it("downloads the pinned runtime when neither copy exists", async () => {
    const resolve = vi.fn(() => null);
    const install = vi.fn(async () => installed);
    const fetch = vi.fn();
    expect(await ai.resolveOfflineBinary({ resourcesPath: "C:/app/resources", userData: "C:/data", fetch, resolve, install }))
      .toEqual(installed);
    expect(install).toHaveBeenCalledWith({ userData: "C:/data", fetch });
  });

  it("propagates the precise missing-runtime error when installation fails", async () => {
    const resolve = vi.fn(() => null);
    const install = vi.fn(async () => { throw new Error(downloader.MISSING_RUNTIME_ERROR); });
    await expect(ai.resolveOfflineBinary({ resourcesPath: "C:/app/resources", userData: "C:/data", resolve, install }))
      .rejects.toThrow(downloader.MISSING_RUNTIME_ERROR);
  });
});

describe("offline download serialization", () => {
  it("queues a second download instead of aborting the first", async () => {
    const queue = ai.createOfflineDownloadQueue();
    const order: string[] = [];
    const first = queue.run(async () => { order.push("first start"); await new Promise(r => setTimeout(r, 20)); order.push("first end"); });
    const second = queue.run(async () => { order.push("second start"); });
    await Promise.all([first, second]);
    expect(order).toEqual(["first start", "first end", "second start"]);
  });
});

describe("offline model selection", () => {
  const gb = 1024 ** 3;

  it("resolves an explicit id before the stored selection and the RAM default", () => {
    expect(ai.resolveOfflineModel({ id: "qwen3-8b-q4", selected: "qwen3-1.7b-q4", ram: 4 * gb })?.id)
      .toBe("qwen3-8b-q4");
  });

  it("resolves the stored selection before the RAM default", () => {
    expect(ai.resolveOfflineModel({ selected: "qwen3-4b-q4", ram: 4 * gb })?.id).toBe("qwen3-4b-q4");
  });

  it("falls back to the RAM default when neither id is usable", () => {
    expect(ai.resolveOfflineModel({ id: "unknown", selected: "stale", ram: 8 * gb })?.id).toBe("qwen3-4b-q4");
  });

  it("persists valid selections and ignores unknown stored ids", () => {
    let stored = "qwen3-8b-q4";
    const selection = ai.createSelectionStore({ read: () => stored, write: id => { stored = id; } });
    expect(selection.get()).toBe("qwen3-8b-q4");
    expect(selection.select("qwen3-1.7b-q4")).toEqual({ ok: true });
    expect(stored).toBe("qwen3-1.7b-q4");
    expect(selection.select("unknown")).toMatchObject({ ok: false });
    expect(stored).toBe("qwen3-1.7b-q4");
    stored = "unknown";
    expect(selection.get()).toBe("");
  });

  it("restarts the runtime when the model path or binary changes", () => {
    expect(ai.needsOfflineRuntimeRestart({
      runtime: true, runtimeModel: "a.gguf", runtimeBinary: "runtime", modelPath: "a.gguf", binaryPath: "runtime",
    })).toBe(false);
    expect(ai.needsOfflineRuntimeRestart({
      runtime: true, runtimeModel: "a.gguf", runtimeBinary: "runtime", modelPath: "b.gguf", binaryPath: "runtime",
    })).toBe(true);
    expect(ai.needsOfflineRuntimeRestart({
      runtime: false, runtimeModel: "a.gguf", runtimeBinary: "runtime", modelPath: "a.gguf", binaryPath: "runtime",
    })).toBe(true);
    expect(ai.needsOfflineRuntimeRestart({
      runtime: true, runtimeModel: "a.gguf", runtimeBinary: "runtime", runtimeContext: 2048,
      modelPath: "a.gguf", binaryPath: "runtime", contextTokens: 4096,
    })).toBe(true);
  });
});

describe("speech warm-up", () => {
  it("warms one or both voice models", () => {
    expect(speech.warmKinds("asr")).toEqual(["asr"]);
    expect(speech.warmKinds("tts")).toEqual(["tts"]);
    expect(speech.warmKinds("both")).toEqual(["asr", "tts"]);
    expect(speech.warmKinds(undefined)).toEqual(["asr", "tts"]);
    expect(speech.warmKinds("other")).toEqual([]);
  });

  it("reports a warm-up failure without rejecting", async () => {
    const warmers = { asr: vi.fn(async () => {}), tts: vi.fn(async () => { throw new Error("TTS is busy."); }) };
    expect(await speech.warmSelected("both", warmers)).toEqual({ ok: false, error: "TTS is busy." });
    expect(warmers.asr).toHaveBeenCalledOnce();
  });

  it("warms all requested models successfully", async () => {
    const warmers = { asr: vi.fn(async () => {}), tts: vi.fn(async () => {}) };
    expect(await speech.warmSelected("tts", warmers)).toEqual({ ok: true });
    expect(warmers.asr).not.toHaveBeenCalled();
    expect(warmers.tts).toHaveBeenCalledOnce();
  });
});

describe("persistent speech child", () => {
  class FakeChild extends EventEmitter {
    stdout = new EventEmitter();
    stderr = new EventEmitter();
    stdin = { write: vi.fn() };
    exitCode: number | null = null;
    killed = false;
    kill() { this.killed = true; this.exitCode = 0; this.emit("exit", 0, null); }
  }

  const session = (spawnImpl: ReturnType<typeof vi.fn>, idleMs = 5000, maxQueue = 2) => speech.createPersistentSession({
    spawn: spawnImpl, command: "fake", args: [], options: {}, idleMs, maxQueue,
    ready: async () => {}, task: async (_state: unknown, work: () => Promise<string>) => work(),
  });

  it("spawns one child and reuses it across queued tasks", async () => {
    const child = new FakeChild();
    const spawnImpl = vi.fn(() => child);
    const persistent = session(spawnImpl);
    await persistent.warm();
    const first = persistent.send(async () => "one");
    const second = persistent.send(async () => "two");
    expect(await Promise.all([first, second])).toEqual(["one", "two"]);
    expect(spawnImpl).toHaveBeenCalledTimes(1);
    await persistent.stop();
  });

  it("keeps the child alive after a single task error", async () => {
    const child = new FakeChild();
    const spawnImpl = vi.fn(() => child);
    const persistent = session(spawnImpl);
    await expect(persistent.send(async () => { throw new Error("bad sentence"); })).rejects.toThrow("bad sentence");
    expect(child.killed).toBe(false);
    expect(await persistent.send(async () => "recovered")).toBe("recovered");
    await persistent.stop();
  });

  it("bounds the queue and kills the child after the idle window", async () => {
    const child = new FakeChild();
    const spawnImpl = vi.fn(() => child);
    const persistent = session(spawnImpl, 5000, 1);
    const blocked = persistent.send(() => new Promise<string>(() => {}));
    await expect(persistent.send(async () => "extra")).rejects.toThrow(/queue is full/i);
    await persistent.stop();
    blocked.catch(() => {});
  });

  it("kills the idle child when the retention window expires", async () => {
    const child = new FakeChild();
    const persistent = session(vi.fn(() => child), 20);
    await persistent.warm();
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(child.killed).toBe(true);
  });
});
