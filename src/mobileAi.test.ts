import { describe, expect, it, vi } from "vitest";
import { createMobileAi, MOBILE_DOCUMENT_CHARS, MOBILE_HISTORY_TURNS, MOBILE_IDLE_UNLOAD_MS, PHONE_CONTEXT_TOKENS, type MobilePlugin } from "./mobileAi";
import { phoneDownloadModel } from "./phoneModels";

function pluginStub() {
  const listeners = new Set<(event: Record<string, unknown>) => void>();
  return {
    emit: (event: Record<string, unknown>) => { for (const listener of listeners) listener(event); },
    plugin: {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => [{ kind: "ollama", baseUrl: "file:///models", ok: true, models: [{ id: "qwen3:0.6b", name: "qwen3", bytes: 500_000_000, source: "ollama" }] }]),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      unload: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true, text: "A chart." })),
      addListener: vi.fn(async (_name: string, callback: (event: Record<string, unknown>) => void) => { listeners.add(callback); return { remove: () => listeners.delete(callback) }; }),
    } as unknown as MobilePlugin,
  };
}

describe("phone context budget", () => {
  it("uses a 2048-token context on memory-pressured phones", () => {
    expect(PHONE_CONTEXT_TOKENS).toBe(2048);
  });

  it("caps the phone document and history inside the adapter", () => {
    const { plugin } = pluginStub();
    const sent = vi.mocked(plugin.ask);
    return createMobileAi(plugin).ask({ id: "c1", provider: "local", model: "m",
      document: { name: "d.pdf", text: "x".repeat(50_000), truncated: false, recognized: false },
      messages: Array.from({ length: 12 }, () => ({ role: "user" as const, content: "y".repeat(5000) })) })
      .then(() => {
        expect(sent.mock.calls[0][0].document.text.length).toBeLessThanOrEqual(MOBILE_DOCUMENT_CHARS);
        expect(sent.mock.calls[0][0].messages).toHaveLength(MOBILE_HISTORY_TURNS);
      });
  });
});

describe("mobile AI adapter", () => {
  it("streams plugin events through the desktop-shaped contract", async () => {
    const { plugin, emit } = pluginStub();
    const ai = createMobileAi(plugin);
    const events: string[] = [];
    ai.onEvent(event => { if (event.type === "delta") events.push(event.text ?? ""); });
    await ai.ask({ id: "a1", provider: "local", model: "qwen3:0.6b", document: { name: "d.pdf", text: "[Page 1]\nhi", truncated: false, recognized: false }, messages: [{ role: "user", content: "Hello" }] });
    emit({ id: "a1", type: "delta", text: "Hello" });
    emit({ id: "a1", type: "done" });
    expect(events).toEqual(["Hello"]);
    expect(plugin.ask).toHaveBeenCalledWith(expect.objectContaining({ id: "a1", provider: "local" }));
  });

  it("exposes detected phone models through localStatus", async () => {
    const { plugin } = pluginStub();
    const result = await createMobileAi(plugin).localStatus([]);
    expect(result[0].models[0].id).toBe("qwen3:0.6b");
  });

  it("normalizes the phone plugin's status object into runtime entries", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => ({
        models: [{ path: "models/qwen.gguf", name: "qwen", kind: "chat", bytes: 500_000_000, source: "phone" }],
        active: "", budget: { ok: true },
      })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const result = await createMobileAi(plugin).localStatus([]);
    expect(result).toEqual([{
      kind: "llama-server", baseUrl: "phone", ok: true,
      models: [{ id: "models/qwen.gguf", name: "qwen", bytes: 500_000_000, source: "phone" }],
    }]);
  });

  it("reports the phone's real model in offline status instead of guessing low memory", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/qwen.gguf", name: "qwen", bytes: 500_000_000 }], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.installed).toBe(true);
    expect(status.model?.id).toBe("models/qwen.gguf");
    expect(status.modelUnavailableReason).toBe("");
  });

  it("gives an honest reason when the phone has no model", async () => {
    const { plugin } = pluginStub();
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.installed).toBe(false);
    expect(status.modelUnavailableReason).toContain("Download a model in Models");
    expect(status.modelUnavailableReason).not.toContain("enough memory");
  });

  it("ensures the phone runtime only when a model is present", async () => {
    const { plugin } = pluginStub();
    const ai = createMobileAi(plugin);
    expect(await ai.offlineEnsure!()).toEqual({ ok: false, error: "Download a model in Models to use Ask AI offline." });
  });

  it("calls the native offlineEnsure first and trusts its result", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      offlineEnsure: vi.fn(async () => ({ ok: true, prepared: true, backend: "cpu" })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    expect(await ai.offlineEnsure!()).toEqual({ ok: true });
    expect(plugin.offlineEnsure).toHaveBeenCalledOnce();
    expect(plugin.status).not.toHaveBeenCalled();
  });

  it("surfaces a native offlineEnsure failure instead of running the status fallback", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/q.gguf", name: "q", bytes: 500 }], active: "", budget: { ok: true } })),
      offlineEnsure: vi.fn(async () => ({ ok: false, error: "That model is not on this device." })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    expect(await ai.offlineEnsure!()).toEqual({ ok: false, error: "That model is not on this device." });
    expect(plugin.offlineEnsure).toHaveBeenCalledOnce();
    expect(plugin.status).not.toHaveBeenCalled();
  });

  it("surfaces a thrown native offlineEnsure failure without its stack trace", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      offlineEnsure: vi.fn(async () => { throw new Error("java.lang.IllegalStateException: boom\n\tat Foo.kt:12"); }),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    expect(await createMobileAi(plugin).offlineEnsure!())
      .toEqual({ ok: false, error: "boom" });
  });

  it("carries prepare freshness and probe details through offline status", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/q.gguf", name: "q", bytes: 500 }], active: "",
        budget: { ok: true }, prepared: false, needsPrepare: true, backend: "cpu", maxNumTokens: 2048,
        probeBackend: "gpu", probeError: "gpu not supported", probeTimedOut: false,
        probeFailures: [{ backend: "gpu", error: "gpu not supported", timedOut: false }] })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.needsPrepare).toBe(true);
    expect(status.probeBackend).toBe("gpu");
    expect(status.probeError).toBe("gpu not supported");
    expect(status.probeTimedOut).toBe(false);
    expect(status.probeFailures).toEqual([{ backend: "gpu", error: "gpu not supported", timedOut: false }]);
  });

  it("reports a phone-sized context window and engine prepared state", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/q.gguf", name: "q", bytes: 500 }], active: "",
        budget: { ok: true }, prepared: true, backend: "cpu", maxNumTokens: 2048 })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.runtime.contextTokens).toBe(2048);
    expect(status.prepared).toBe(true);
  });

  it("carries measured decode rate and first-token latency into offline status", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/q.gguf", name: "q", bytes: 500 }], active: "",
        budget: { ok: true }, prepared: true, backend: "gpu", maxNumTokens: 2048,
        decodeTokensPerSecond: 6.23, timeToFirstTokenSeconds: 1.42 })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.backend).toBe("gpu");
    expect(status.decodeTokensPerSecond).toBe(6.23);
    expect(status.timeToFirstTokenSeconds).toBe(1.42);
  });

  it("omits measurements when the runtime has not reported them", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/q.gguf", name: "q", bytes: 500 }], active: "",
        budget: { ok: true }, prepared: true })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.decodeTokensPerSecond).toBeUndefined();
    expect(status.timeToFirstTokenSeconds).toBeUndefined();
  });

  it("imports a local model through the native file picker", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      pickModel: vi.fn(async () => ({ models: [{ path: "models/picked.gguf", name: "picked", bytes: 400 }], active: "", budget: { ok: true } })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    expect(await createMobileAi(plugin).importLocalModel!()).toEqual({ ok: true });
    expect(plugin.pickModel).toHaveBeenCalledOnce();
  });

  it("does not claim no model when the phone bridge is not ready", async () => {
    const plugin = {
      status: vi.fn(async () => { throw new Error("bridge closed"); }),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.modelUnavailableReason).not.toContain("No offline model");
    expect(status.modelUnavailableReason).toMatch(/not ready/i);
  });

  it("marks a detected phone model as installed in the catalog", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/q.gguf", name: "A different name", bytes: 500 }], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const catalog = await createMobileAi(plugin).offlineCatalog();
    expect(catalog[0].installed).toBe(true);
  });

  it("marks the active phone model as selected in the catalog", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [
        { path: "models/old.gguf", name: "Old", bytes: 300 },
        { path: "models/new.gguf", name: "New", bytes: 400 },
      ], active: "models/new.gguf", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const catalog = await createMobileAi(plugin).offlineCatalog();
    expect(catalog.find(model => model.id === "models/new.gguf")?.selected).toBe(true);
    expect(catalog.find(model => model.id === "models/old.gguf")?.selected).toBe(false);
  });

  it("passes the selected model path as a named bridge argument", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      selectModel: vi.fn(async () => ({ models: [], active: "models/gemma.gguf", budget: { ok: true } })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    expect(await createMobileAi(plugin).offlineSelect("models/gemma.gguf")).toEqual({ ok: true });
    expect(plugin.selectModel).toHaveBeenCalledWith({ path: "models/gemma.gguf" });
  });

  it("reports verification state of a detected phone model", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [{ path: "models/raw.gguf", name: "raw", bytes: 300, verified: false }], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const status = await createMobileAi(plugin).offlineStatus();
    expect(status.installed).toBe(true);
    expect(status.verified).toBe(false);
    expect(status.modelState).toBe("damaged");
    expect(status.modelUnavailableReason).toMatch(/verified/i);
  });

  it("browses Hugging Face models through the native plugin", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      hfSearch: vi.fn(async () => ({ ok: true, models: [{ id: "org/qwen.litertlm", downloads: 42, size: 500_000_000, ollamaCompatible: false }] })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    const result = await ai.hfScan("qwen", 1_000_000_000);
    expect(result.ok).toBe(true);
    expect(result.models?.[0].id).toBe("org/qwen.litertlm");
    expect(plugin.hfSearch).toHaveBeenCalledWith({ query: "qwen", maxBytes: 1_000_000_000 });
  });

  it("normalizes the drawer's default and empty HF queries to qwen and maps results", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      hfSearch: vi.fn(async () => ({ ok: true, models: [
        { id: "org/qwen.litertlm", downloads: 12, size: 400_000_000, ollamaCompatible: false },
      ] })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    const result = await ai.hfScan("chat", 1_000_000_000);
    expect(plugin.hfSearch).toHaveBeenCalledWith({ query: "qwen", maxBytes: 1_000_000_000 });
    expect(result.models).toEqual([{
      id: "org/qwen.litertlm", downloads: 12, size: 400_000_000, ollamaCompatible: false,
    }]);
    await ai.hfScan("", 1_000_000_000);
    expect(plugin.hfSearch).toHaveBeenLastCalledWith({ query: "qwen", maxBytes: 1_000_000_000 });
    await ai.hfScan("   ", 1_000_000_000);
    expect(plugin.hfSearch).toHaveBeenLastCalledWith({ query: "qwen", maxBytes: 1_000_000_000 });
    await ai.hfScan("llama", 1_000_000_000);
    expect(plugin.hfSearch).toHaveBeenLastCalledWith({ query: "llama", maxBytes: 1_000_000_000 });
  });

  it("trims HF queries and treats Chat case-insensitively as the default", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      hfSearch: vi.fn(async () => ({ ok: true, models: [] })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    await ai.hfScan("  Chat  ", 1_000_000_000);
    expect(plugin.hfSearch).toHaveBeenLastCalledWith({ query: "qwen", maxBytes: 1_000_000_000 });
    await ai.hfScan("  llama  ", 1_000_000_000);
    expect(plugin.hfSearch).toHaveBeenLastCalledWith({ query: "llama", maxBytes: 1_000_000_000 });
  });

  it("surfaces failed HF lookups as a notice without dropping successful models", async () => {
    const makePlugin = (failedLookups: number) => ({
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      hfSearch: vi.fn(async () => ({ ok: true, failedLookups, models: [
        { id: "org/qwen.litertlm", downloads: 12, size: 400_000_000, ollamaCompatible: false },
      ] })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin);
    const result = await createMobileAi(makePlugin(2)).hfScan("qwen", 1_000_000_000);
    expect(result.ok).toBe(true);
    expect(result.models).toEqual([{ id: "org/qwen.litertlm", downloads: 12, size: 400_000_000, ollamaCompatible: false }]);
    expect(result.error).toMatch(/2 models couldn't be checked/);
    const oneFailed = await createMobileAi(makePlugin(1)).hfScan("qwen", 1_000_000_000);
    expect(oneFailed.ok).toBe(true);
    expect(oneFailed.models).toHaveLength(1);
    expect(oneFailed.error).toMatch(/1 model couldn't be checked/);
    const clean = await createMobileAi(makePlugin(0)).hfScan("qwen", 1_000_000_000);
    expect(clean.ok).toBe(true);
    expect(clean.error).toBeUndefined();
  });

  it("pulls a pinned Hugging Face file into phone storage", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      hfModel: vi.fn(async () => ({ ok: true, url: "https://huggingface.co/org/model/resolve/main/model.litertlm",
        sha256: "a".repeat(64), bytes: 500, paramsB: 0.6, quant: "Q8", name: "model" })),
      download: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    expect(await createMobileAi(plugin).hfPull("org/model")).toEqual({ ok: true });
    expect(plugin.download).toHaveBeenCalledWith(expect.objectContaining({ sha256: "a".repeat(64), name: "model" }));
  });

  it("rejects non-loopback or path-bearing local runtime endpoints", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => ({ models: [], active: "", budget: { ok: true }, remote: [
        { kind: "ollama", baseUrl: "http://evil.example:11434", ok: true, models: [{ id: "a", name: "a", bytes: 0, source: "ollama" }] },
        { kind: "ollama", baseUrl: "http://127.0.0.1:11434/api", ok: true, models: [{ id: "b", name: "b", bytes: 0, source: "ollama" }] },
        { kind: "ollama", baseUrl: "http://127.0.0.1:11434", ok: true, models: [{ id: "c", name: "c", bytes: 0, source: "ollama" }] },
      ] })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const statuses = await createMobileAi(plugin).localStatus([]);
    expect(statuses).toHaveLength(1);
    expect(statuses[0].baseUrl).toBe("http://127.0.0.1:11434");
  });

  it("reports the resolved HF file size during download progress", async () => {
    const bridge: { progress?: (event: { percent: number }) => void } = {};
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      hfModel: vi.fn(async () => ({ ok: true, url: "https://huggingface.co/org/model/resolve/main/m.litertlm",
        sha256: "a".repeat(64), bytes: 123_456_789, paramsB: 0.6, quant: "Q8", name: "m" })),
      download: vi.fn(async () => {
        bridge.progress?.({ percent: 50 });
        return { models: [], active: "", budget: { ok: true } };
      }),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async (name: string, callback: (event: unknown) => void) => {
        if (name === "downloadProgress") bridge.progress = callback as (event: { percent: number }) => void;
        return { remove: () => {} };
      }),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    const updates: { total: number }[] = [];
    const stop = ai.onOfflineProgress(update => updates.push({ total: update.total }));
    await Promise.resolve();
    await ai.hfPull("org/model");
    expect(updates[0].total).toBe(123_456_789);
    stop();
  });

  it("routes GGUF models through our llama.cpp engine", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      llamaAsk: vi.fn(async () => ({ ok: true, engine: "llama.cpp" })),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    await createMobileAi(plugin).ask({ id: "g1", provider: "local", model: "models/bonsai-2-4B.gguf",
      document: { name: "d.pdf", text: "hello", truncated: false, recognized: false },
      messages: [{ role: "user", content: "Explain this" }] });
    expect(plugin.llamaAsk).toHaveBeenCalledWith(expect.objectContaining({
      id: "g1", ggufPath: "models/bonsai-2-4B.gguf", question: "Explain this", nCtx: 2048,
    }));
    const request = (plugin.llamaAsk as ReturnType<typeof vi.fn>).mock.calls[0][0] as { threads: number };
    expect(request.threads).toBeGreaterThanOrEqual(2);
    expect(request.threads).toBeLessThanOrEqual(6);
    expect(plugin.ask).not.toHaveBeenCalled();
  });

  it("clamps max output tokens to the phone llama.cpp cap", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      llamaAsk: vi.fn(async () => ({ ok: true, engine: "llama.cpp" })),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    await createMobileAi(plugin).ask({ id: "g2", provider: "local", model: "models/bonsai-2-4B.gguf",
      maxOutputTokens: 4096,
      document: { name: "d.pdf", text: "hello", truncated: false, recognized: false },
      messages: [{ role: "user", content: "Explain this" }] });
    expect(plugin.llamaAsk).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 2048 }));
  });

  it("forwards cancellation and vision requests", async () => {
    const { plugin } = pluginStub();
    const ai = createMobileAi(plugin);
    await ai.cancel("a1");
    await ai.visionDescribe({ baseUrl: "file:///models", model: "smolvl2", image: "data:image/jpeg;base64,AA" });
    expect(plugin.cancel).toHaveBeenCalledWith("a1");
    expect(plugin.visionDescribe).toHaveBeenCalledWith(expect.objectContaining({ model: "smolvl2" }));
  });

  it("caps document text and history before the phone bridge sees them", async () => {
    const { plugin } = pluginStub();
    const ai = createMobileAi(plugin);
    const text = Array.from({ length: 40 }, (_, index) =>
      `[Page ${index + 1}]\n${"word ".repeat(400)}`).join("\n\n");
    const messages = Array.from({ length: 10 }, (_, index) => ({
      role: (index % 2 ? "assistant" : "user") as "assistant" | "user",
      content: `${index}:${"x".repeat(5_000)}`,
    }));
    await ai.ask({ id: "a1", provider: "local", model: "phone", document: { name: "d.pdf", text, truncated: false, recognized: false }, messages });
    const sent = vi.mocked(plugin.ask).mock.calls[0][0];
    expect(sent.document.text.length).toBeLessThanOrEqual(MOBILE_DOCUMENT_CHARS);
    expect(sent.document.text).toContain("[Page 1]");
    expect(sent.document.text).toContain("[Page 40]");
    expect(sent.document.truncated).toBe(true);
    expect(sent.messages).toHaveLength(MOBILE_HISTORY_TURNS);
    expect(sent.messages.every(message => message.content.length <= 1_200)).toBe(true);
  });

  it("unloads the phone model after an idle finished turn", async () => {
    vi.useFakeTimers();
    try {
      const { plugin, emit } = pluginStub();
      const ai = createMobileAi(plugin);
      const stop = ai.onEvent(() => {});
      await ai.ask({ id: "a1", provider: "local", model: "phone", document: { name: "d.pdf", text: "hello", truncated: false, recognized: false }, messages: [{ role: "user", content: "Hello" }] });
      emit({ id: "a1", type: "done" });
      vi.advanceTimersByTime(MOBILE_IDLE_UNLOAD_MS);
      await Promise.resolve();
      expect(plugin.unload).toHaveBeenCalledOnce();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes a listener that registers after it was dropped", async () => {
    let release!: (value: { remove(): void }) => void;
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(() => new Promise<{ remove(): void }>(resolve => { release = resolve; })),
    } as unknown as MobilePlugin;
    const stop = createMobileAi(plugin).onEvent(() => {});
    stop();
    const remove = vi.fn();
    release({ remove });
    await Promise.resolve();
    await Promise.resolve();
    expect(remove).toHaveBeenCalledOnce();
  });

  it("does not throw when a listener handle cannot be removed on panel close", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => []),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => { throw new Error("bridge closed"); } })),
    } as unknown as MobilePlugin;
    const stop = createMobileAi(plugin).onEvent(() => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(() => stop()).not.toThrow();
  });

  it("downloads a verified phone model and streams progress", async () => {
    const bridge: { progress?: (event: { percent: number }) => void } = {};
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      download: vi.fn(async () => ({ models: [{ path: "models/qwen.litertlm", name: "Qwen3 0.6B", bytes: 614_236_160 }], active: "", budget: { ok: true } })),
      remove: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async (name: string, callback: (event: unknown) => void) => {
        if (name === "downloadProgress") bridge.progress = callback as (event: { percent: number }) => void;
        return { remove: () => {} };
      }),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    const catalog = await ai.offlineCatalog();
    expect(catalog[0]).toMatchObject({ name: phoneDownloadModel().name, installed: false });
    const updates: { at: number; total: number }[] = [];
    const stop = ai.onOfflineProgress(update => updates.push({ at: update.at, total: update.total }));
    await Promise.resolve();
    expect(await ai.offlineDownload(catalog[0].id)).toEqual({ ok: true });
    expect(plugin.download).toHaveBeenCalledWith(expect.objectContaining({ name: phoneDownloadModel().name }));
    bridge.progress?.({ percent: 50 });
    const total = phoneDownloadModel().bytes;
    expect(updates[0]).toEqual({ at: Math.round(total * 50 / 100), total });
    stop();
  });

  it("surfaces an existing local runtime and forwards questions to it", async () => {
    const plugin = {
      status: vi.fn(async () => ({ models: [], active: "", budget: { ok: true } })),
      localStatus: vi.fn(async () => ({ models: [], active: "", budget: { ok: true }, remote: [{
        kind: "ollama", baseUrl: "http://127.0.0.1:11434", ok: true,
        models: [{ id: "qwen3:0.6b", name: "qwen3", bytes: 0, source: "ollama" }],
      }] })),
      ask: vi.fn(async () => true),
      cancel: vi.fn(async () => true),
      visionDescribe: vi.fn(async () => ({ ok: true })),
      addListener: vi.fn(async () => ({ remove: () => {} })),
    } as unknown as MobilePlugin;
    const ai = createMobileAi(plugin);
    const statuses = await ai.localStatus([]);
    expect(statuses.find(entry => entry.baseUrl === "http://127.0.0.1:11434")).toBeDefined();
    await ai.ask({ id: "x1", provider: "local", model: "qwen3:0.6b", baseUrl: "http://127.0.0.1:11434",
      document: { name: "d.pdf", text: "[Page 1]\nhi", truncated: false, recognized: false },
      messages: [{ role: "user", content: "Hello" }] });
    expect(plugin.ask).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: "http://127.0.0.1:11434" }));
  });
});
