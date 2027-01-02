import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const local = require("../electron/local-runtime.cjs");

describe("local runtime model parsing", () => {
  it("reads Ollama's local model library with sizes", () => {
    const models = local.parseOllamaTags({ models: [
      { name: "qwen3:1.7b", size: 1_400_000_000, modified_at: "2026-01-01" },
      { name: "gemma3:4b", size: 3_400_000_000 },
      { name: "bad/model", size: "huge" },
    ] });
    expect(models).toEqual([
      { id: "qwen3:1.7b", name: "qwen3:1.7b", bytes: 1_400_000_000, source: "ollama" },
      { id: "gemma3:4b", name: "gemma3:4b", bytes: 3_400_000_000, source: "ollama" },
    ]);
  });

  it("reads a running llama-server's model list", () => {
    const models = local.parseLlamaModels({ data: [{ id: "local-model" }, { id: "bad id" }] });
    expect(models).toEqual([{ id: "local-model", name: "local-model", bytes: 0, source: "llama-server" }]);
  });

  it("rejects endpoints that are not on this computer", () => {
    const endpoints = local.parseLocalEndpoints([
      { kind: "ollama", baseUrl: "http://127.0.0.1:11434" },
      { kind: "ollama", baseUrl: "https://example.com" },
      { kind: "llama-server", baseUrl: "http://localhost:8080" },
    ]);
    expect(endpoints).toEqual([
      { kind: "ollama", baseUrl: "http://127.0.0.1:11434" },
      { kind: "llama-server", baseUrl: "http://localhost:8080" },
    ]);
  });
});

describe("local runtime health", () => {
  it("surfaces an HTTP error body instead of a guessed memory problem", async () => {
    const fetch = vi.fn(async () => new Response("ollama exploded", { status: 500 }));
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const [status] = await runtime.status();
    expect(status.ok).toBe(false);
    expect(status.error).toMatch(/500.*ollama exploded/i);
  });
});
describe("local runtime probes and bundled tokens", () => {
  it("maps a refused connection to a clear probe error", async () => {
    const fetch = vi.fn(async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }); });
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const [status] = await runtime.status();
    expect(status.ok).toBe(false);
    expect(status.error).toMatch(/isn't running/i);
  });

  it("maps a probe timeout to a clear error", async () => {
    const fetch = vi.fn(async () => { throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" }); });
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const [status] = await runtime.status();
    expect(status.ok).toBe(false);
    expect(status.error).toMatch(/didn't respond in time/i);
  });

  it("sends the bundled bearer token when probing an endpoint that has one", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ data: [] })));
    const runtime = local.createLocalRuntime({ fetch,
      endpoints: [{ kind: "llama-server", baseUrl: "http://127.0.0.1:8080", token: "secret" }] });
    await runtime.status();
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer secret" });
  });

  it("sends the bundled bearer token on route and describe requests", async () => {
    const fetch = vi.fn(async (_url: string, options: any) => {
      if (JSON.parse(options.body).stream === false) return Response.json({ choices: [{ message: { content: "NONE" } }] });
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n'));
          controller.close();
        },
      }));
    });
    const runtime = local.createLocalRuntime({ fetch,
      endpoints: [{ kind: "llama-server", baseUrl: "http://127.0.0.1:8080", token: "secret" }] });
    await runtime.route({ baseUrl: "http://127.0.0.1:8080", model: "m", question: "q", documents: [] }, new AbortController().signal);
    await runtime.describe({ baseUrl: "http://127.0.0.1:8080", model: "vlm", image: "data:image/jpeg;base64,QUJD" },
      () => {}, new AbortController().signal);
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer secret" });
    expect(fetch.mock.calls[1][1].headers).toMatchObject({ Authorization: "Bearer secret" });
  });
});

describe("local memory budget", () => {
  const available = 8 * 1024 ** 3;

  it("fits a small model at the default context", () => {
    const budget = local.localBudget({ model: "qwen3:0.6b", bytes: 523_000_000, contextTokens: 4096, availableBytes: available });
    expect(budget.ok).toBe(true);
    expect(budget.contextTokens).toBe(4096);
    expect(budget.totalBytes).toBeLessThan(available);
  });

  it("steps context down before refusing a request", () => {
    const budget = local.localBudget({ model: "qwen3:4b", bytes: 2_500_000_000, contextTokens: 4096, availableBytes: 1_500_000_000 });
    expect(budget.ok).toBe(false);
    expect(budget.contextTokens).toBe(2048);
    expect(budget.totalBytes).toBeGreaterThan(1_500_000_000);
  });

  it("uses conservative metadata for an unknown model", () => {
    const known = local.localBudget({ model: "mystery", bytes: 0, contextTokens: 4096, availableBytes: available });
    const unknown = local.localBudget({ model: "mystery", bytes: 0, contextTokens: 4096, availableBytes: available });
    expect(unknown.totalBytes).toBe(known.totalBytes);
    expect(unknown.totalBytes).toBeGreaterThan(0);
  });
});

describe("local passage retrieval", () => {
  const text = "[Page 1]\nThe cat sits on the mat.\n\n[Page 2]\nA quantum proof explains entanglement.\n\n[Page 3]\nAnother mat for the cat.\n\n";

  it("ranks pages by the question and keeps their page numbers", () => {
    const passages = local.selectPassages(text, "What does the quantum proof explain?", 200);
    expect(passages).toHaveLength(1);
    expect(passages[0].page).toBe(2);
    expect(passages[0].text).toContain("quantum proof");
  });

  it("respects the character limit", () => {
    const passages = local.selectPassages(text, "cat mat", 20);
    const total = passages.reduce((sum: number, p: { text: string }) => sum + p.text.length, 0);
    expect(total).toBeLessThanOrEqual(20);
  });
});

describe("local answering", () => {
  function sse(chunks: string[]) {
    return new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }));
  }

  function ndjson(chunks: string[]) {
    return new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }), { headers: { "Content-Type": "application/x-ndjson" } });
  }

  it("streams a local answer through Ollama's native chat endpoint", async () => {
    const fetch = vi.fn(async () => ndjson([
      '{"message":{"role":"assistant","content":"Hello"},"done":false}\n',
      '{"message":{"role":"assistant","content":" world"},"done":false}\n',
      '{"message":{"role":"assistant","content":""},"done":true,"done_reason":"stop"}\n',
    ]));
    const runtime = local.createLocalRuntime({ fetch, availableBytes: 8 * 1024 ** 3,
      endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const emitted: string[] = [];
    await runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b", document: { name: "notes.pdf", text: "[Page 1]\nHello world.\n\n", truncated: false, recognized: false }, messages: [{ role: "user", content: "Say hello" }] }, (text: string) => emitted.push(text), new AbortController().signal);
    expect(emitted.join("")).toBe("Hello world");
    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:11434/api/chat", expect.objectContaining({ method: "POST" }));
    const options = fetch.mock.calls[0][1];
    expect(options.headers.Accept).toBe("application/x-ndjson");
    const body = JSON.parse(options.body);
    expect(body.stream).toBe(true);
    expect(body.options).toEqual({ num_ctx: 4096, num_predict: body.options.num_predict });
    expect(body.options.num_predict).toBeGreaterThan(0);
    expect(body.max_tokens).toBeUndefined();
  });

  it("decodes split, unicode and unterminated Ollama NDJSON lines", async () => {
    const fetch = vi.fn(async () => ndjson([
      '{"message":{"content":"caf',
      'é ✓"},"done":false}\n{"message":{"content":"!"},"done":true,"done_reason":"stop"}',
    ]));
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const emitted: string[] = [];
    await runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "m",
      document: { name: "n.pdf", text: "[Page 1]\ntext", truncated: false, recognized: false },
      messages: [{ role: "user", content: "hi" }] }, (text: string) => emitted.push(text), new AbortController().signal);
    expect(emitted.join("")).toBe("café ✓!");
  });

  it("reports an Ollama length stop as an output limit", async () => {
    const fetch = vi.fn(async () => ndjson([
      '{"message":{"content":"{\\"questions\\":["},"done":false}\n',
      '{"message":{"content":""},"done":true,"done_reason":"length"}\n',
    ]));
    const runtime = local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await expect(runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "m",
      document: { name: "n.pdf", text: "[Page 1]\ntext", truncated: false, recognized: false },
      messages: [{ role: "user", content: "hi" }] }, () => {}, new AbortController().signal))
      .rejects.toThrow(/output limit/i);
  });

  it("rejects empty, unreadable and incomplete Ollama streams", async () => {
    const runtimeFor = (chunks: string[]) => {
      const fetch = vi.fn(async () => ndjson(chunks));
      return local.createLocalRuntime({ fetch, endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    };
    const ask = (runtime: ReturnType<typeof local.createLocalRuntime>) => runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "m",
      document: { name: "n.pdf", text: "[Page 1]\ntext", truncated: false, recognized: false },
      messages: [{ role: "user", content: "hi" }] }, () => {}, new AbortController().signal);
    await expect(ask(runtimeFor([]))).rejects.toThrow(/without a complete answer/i);
    await expect(ask(runtimeFor(['not json\n']))).rejects.toThrow(/unreadable answer/i);
    await expect(ask(runtimeFor(['{"message":{"content":"hi"},"done":false}\n']))).rejects.toThrow(/without a complete answer/i);
  });

  it("disables Qwen3 thinking on bundled llama-server requests", async () => {
    const fetch = vi.fn(async () => sse([
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
    ]));
    const runtime = local.createLocalRuntime({ fetch, availableBytes: 8 * 1024 ** 3,
      endpoints: [{ kind: "llama-server", baseUrl: "http://127.0.0.1:8080" }] });
    await runtime.ask({ baseUrl: "http://127.0.0.1:8080", model: "qwen3-1.7b-q4",
      document: { name: "notes.pdf", text: "[Page 1]\nHello.\n\n", truncated: false, recognized: false },
      messages: [{ role: "user", content: "Generate" }] }, () => {}, new AbortController().signal);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(body.think).toBeUndefined();
    expect(body.options).toBeUndefined();
  });

  it("disables Qwen3 thinking for Ollama but leaves other models unchanged", async () => {
    const fetch = vi.fn(async () => ndjson([
      '{"message":{"content":"ok"},"done":true,"done_reason":"stop"}\n',
    ]));
    const runtime = local.createLocalRuntime({ fetch, availableBytes: 8 * 1024 ** 3,
      endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const ask = (model: string) => runtime.ask({ baseUrl: "http://127.0.0.1:11434", model,
      document: { name: "notes.pdf", text: "[Page 1]\nHello.\n\n", truncated: false, recognized: false },
      messages: [{ role: "user", content: "Say hello" }] }, () => {}, new AbortController().signal);
    await ask("qwen3:1.7b");
    expect(JSON.parse(fetch.mock.calls[0][1].body).think).toBe(false);
    await ask("gemma3:4b");
    expect(JSON.parse(fetch.mock.calls[1][1].body).think).toBeUndefined();
    expect(JSON.parse(fetch.mock.calls[1][1].body).chat_template_kwargs).toBeUndefined();
  });

  it("lets the runtime report its own failure instead of inventing a memory error", async () => {
    const fetch = vi.fn(async () => new Response("model failed to load", { status: 500 }));
    const runtime = local.createLocalRuntime({ fetch, availableBytes: 100_000_000,
      endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    await expect(runtime.ask({ baseUrl: "http://127.0.0.1:11434", model: "huge:70b", bytes: 90_000_000,
      document: { name: "notes.pdf", text: "[Page 1]\nHello.\n\n", truncated: false, recognized: false },
      messages: [{ role: "user", content: "question" }] }, () => {}, new AbortController().signal))
      .rejects.toThrow(/500.*model failed to load/i);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("unloads the previous model before switching", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (String(url).endsWith("/api/generate")) return Response.json({});
      return ndjson(['{"message":{"content":"ok"},"done":true,"done_reason":"stop"}\n']);
    });
    const client = local.createLocalRuntime({ fetch, availableBytes: 8 * 1024 ** 3,
      endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const req = (model: string) => ({ baseUrl: "http://127.0.0.1:11434", model, bytes: 500_000_000,
      document: { name: "n.pdf", text: "[Page 1]\ntext", truncated: false, recognized: false },
      messages: [{ role: "user", content: "hi" }] });
    await client.ask(req("qwen3:0.6b"), () => {}, new AbortController().signal);
    await client.ask(req("qwen3:1.7b"), () => {}, new AbortController().signal);
    const unload = fetch.mock.calls.find(call => String(call[0]).endsWith("/api/generate"));
    expect(unload).toBeDefined();
    expect(JSON.parse(unload![1].body)).toMatchObject({ model: "qwen3:0.6b", keep_alive: 0 });
  });

  it("routes only documents the model says the question needs", async () => {
    const fetch = vi.fn(async () => Response.json({
      choices: [{ message: { content: "HCI Basics" } }],
    }));
    const client = local.createLocalRuntime({ fetch, availableBytes: 8 * 1024 ** 3,
      endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    const needed = await client.route({
      baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b", question: "What does the HCI Basics handout say?",
      documents: [{ id: "a", name: "HCI Basics" }, { id: "b", name: "Design Patterns" }],
    }, new AbortController().signal);
    expect(needed).toEqual(["HCI Basics"]);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.stream).toBe(false);
  });

  it("returns no document names when the model says none are needed", async () => {
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: "NONE" } }] }));
    const client = local.createLocalRuntime({ fetch, availableBytes: 8 * 1024 ** 3,
      endpoints: [{ kind: "ollama", baseUrl: "http://127.0.0.1:11434" }] });
    expect(await client.route({ baseUrl: "http://127.0.0.1:11434", model: "qwen3:1.7b", question: "Explain this page", documents: [{ id: "a", name: "HCI Basics" }] }, new AbortController().signal)).toEqual([]);
  });

  it("refuses a non-loopback endpoint before sending document text", async () => {
    const fetch = vi.fn();
    const runtime = local.createLocalRuntime({ fetch, endpoints: [] });
    await expect(runtime.ask({ baseUrl: "https://example.com", model: "m", document: { name: "notes.pdf", text: "secret", truncated: false, recognized: false }, messages: [{ role: "user", content: "question" }] }, () => {}, new AbortController().signal)).rejects.toThrow(/loopback/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("local runtime model capabilities", () => {
  it("reads Ollama's declared vision capability without guessing from model names", () => {
    expect(local.parseOllamaCapabilities({ capabilities: ["completion", "vision"] })).toBe(true);
    expect(local.parseOllamaCapabilities({ capabilities: ["completion"] })).toBe(false);
    expect(local.parseOllamaCapabilities({ modelinfo: { "clip.has_vision_encoder": true } })).toBeUndefined();
    expect(local.parseOllamaCapabilities({})).toBeUndefined();
  });
});
