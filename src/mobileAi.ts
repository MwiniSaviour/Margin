import { phoneDownloadModel, PHONE_DOWNLOAD_MODELS } from "./phoneModels";

export interface PhoneRuntimeModel {
  path?: string;
  id?: string;
  name: string;
  bytes: number;
  source?: string;
  verified?: boolean;
}

export interface MobilePluginStatus {
  models: PhoneRuntimeModel[];
  active: string;
  budget: { ok: boolean };
  prepared?: boolean;
  needsPrepare?: boolean;
  backend?: string;
  maxNumTokens?: number;
  decodeTokensPerSecond?: number;
  timeToFirstTokenSeconds?: number;
  probeBackend?: string;
  probeError?: string;
  probeTimedOut?: boolean;
  probeFailures?: { backend: string; error?: string; timedOut?: boolean }[];
  remote?: LocalRuntimeStatus[];
}

export interface HfPhoneModel { id: string; downloads?: number; size?: number; ollamaCompatible?: boolean }
export interface HfPhoneFile { ok: boolean; url: string; sha256: string; bytes: number; paramsB: number; quant: string; name: string; error?: string }

export interface PhoneDownloadRequest {
  url: string;
  name: string;
  kind: string;
  paramsB: number;
  quant: string;
  sha256: string;
}

/** Keep a phone-sized prompt: the bridge otherwise forwards the whole document. */
export const MOBILE_DOCUMENT_CHARS = 12_000;
export const MOBILE_HISTORY_TURNS = 4;
export const MOBILE_HISTORY_TURN_CHARS = 1_200;
export const MOBILE_CONTEXT_CHARS = 4_000;
export const MOBILE_IDLE_UNLOAD_MS = 60_000;
export const PHONE_CONTEXT_TOKENS = 2048;
export const PHONE_MAX_OUTPUT_TOKENS = 2048;

type AskRequest = Parameters<StudyGuideAi["ask"]>[0];

function cap(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}

export function mobileDocumentText(text: string, limit = MOBILE_DOCUMENT_CHARS): string {
  if (text.length <= limit) return text;
  const blocks = text.split(/(?=\[Page \d+\]\n)/).flatMap(block => {
    const match = /^\[Page (\d+)\]\n([\s\S]*)$/.exec(block);
    return match ? [{ page: Number(match[1]), body: match[2].trim() }] : [];
  });
  if (!blocks.length) return text.slice(0, limit);
  const slots = Math.min(blocks.length, 12);
  const pageChars = Math.max(200, Math.floor(limit / slots) - 24);
  return Array.from({ length: slots }, (_, index) =>
    blocks[Math.round(index * (blocks.length - 1) / Math.max(1, slots - 1))])
    .map(({ page, body }) => `[Page ${page}]\n${body.slice(0, pageChars)}`)
    .join("\n\n")
    .slice(0, limit);
}

export function capMobileAsk(request: AskRequest): AskRequest {
  const text = mobileDocumentText(request.document.text);
  return {
    ...request,
    document: {
      ...request.document,
      text,
      truncated: request.document.truncated || text.length < request.document.text.length,
    },
    messages: request.messages.slice(-MOBILE_HISTORY_TURNS).map(message => ({
      ...message,
      content: cap(message.content, MOBILE_HISTORY_TURN_CHARS),
      ...(message.context ? { context: { ...message.context, text: cap(message.context.text, MOBILE_CONTEXT_CHARS) } } : {}),
    })),
  };
}

function isLoopbackEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")
      && (url.pathname === "" || url.pathname === "/") && !url.search && !url.hash
      && !url.username && !url.password;
  } catch { return false; }
}

function runtimeStatuses(value: unknown): LocalRuntimeStatus[] {
  if (Array.isArray(value)) return value as LocalRuntimeStatus[];
  const status = value as MobilePluginStatus | null | undefined;
  const models = status?.models;
  const result: LocalRuntimeStatus[] = [];
  if (Array.isArray(models) && models.length) {
    result.push({
      kind: "llama-server",
      baseUrl: "phone",
      ok: true,
      models: models.map(model => ({
        id: model.id || model.path || model.name,
        name: model.name || model.path || model.id || "Phone model",
        bytes: Number(model.bytes) || 0,
        source: "phone" as const,
      })),
    });
  }
  if (Array.isArray(status?.remote)) {
    result.push(...status!.remote!.filter(entry => isLoopbackEndpoint(entry.baseUrl)));
  }
  return result;
}

function measuredNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

async function mobileOfflineStatus(plugin: MobilePlugin): Promise<OfflineRuntimeStatus> {
  let status: MobilePluginStatus | null = null;
  let bridgeError = false;
  let models: PhoneRuntimeModel[] = [];
  let active = "";
  let budgetOk = false;
  try {
    status = await plugin.status();
    models = Array.isArray(status?.models) ? status.models : [];
    active = status?.active ?? "";
    budgetOk = status?.budget?.ok === true;
  } catch { bridgeError = true; }
  const chosen = models.find(model => (model.id || model.path || model.name) === active) ?? models[0] ?? null;
  const id = chosen ? (chosen.id || chosen.path || chosen.name) : "";
  const unverified = chosen?.verified === false;
  const decodeTokensPerSecond = measuredNumber(status?.decodeTokensPerSecond);
  const timeToFirstTokenSeconds = measuredNumber(status?.timeToFirstTokenSeconds);
  return {
    totalRamBytes: 0,
    selectedModel: id,
    modelUnavailableReason: !chosen ? bridgeError ? "The phone AI runtime is not ready yet."
      : "Download a model in Models to use Ask AI offline."
      : unverified ? "The detected model could not be verified. Download it again."
        : budgetOk ? "" : "This phone is low on memory; close other apps and try again.",
    model: chosen ? { id, name: chosen.name || id, sizeBytes: Number(chosen.bytes) || 0,
      contextTokens: Number(status?.maxNumTokens) || PHONE_CONTEXT_TOKENS, license: "" } : null,
    prepared: status?.prepared === true,
    verified: chosen?.verified === true,
    backend: status?.backend || "cpu",
    ...(status?.needsPrepare !== undefined ? { needsPrepare: status.needsPrepare === true } : {}),
    ...(status?.probeBackend ? { probeBackend: status.probeBackend } : {}),
    ...(status?.probeError ? { probeError: status.probeError } : {}),
    ...(status?.probeTimedOut !== undefined ? { probeTimedOut: status.probeTimedOut === true } : {}),
    ...(Array.isArray(status?.probeFailures) ? { probeFailures: status.probeFailures.map(failure => ({
      backend: String(failure?.backend ?? ""),
      ...(failure?.error ? { error: String(failure.error) } : {}),
      timedOut: failure?.timedOut === true,
    })) } : {}),
    ...(decodeTokensPerSecond !== undefined ? { decodeTokensPerSecond } : {}),
    ...(timeToFirstTokenSeconds !== undefined ? { timeToFirstTokenSeconds } : {}),
    installed: !!chosen,
    modelState: !chosen ? "missing" : unverified ? "damaged" : budgetOk ? "ready" : "error",
    runtime: { state: chosen && budgetOk && !unverified ? "ready" : "stopped", baseUrl: "phone", token: "", modelPath: id,
      contextTokens: Number(status?.maxNumTokens) || PHONE_CONTEXT_TOKENS, error: "" },
  };
}

export interface MobilePlugin {
  status(): Promise<MobilePluginStatus>;
  offlineEnsure?(): Promise<{ ok: boolean; error?: string; backend?: string; prepared?: boolean }>;
  takeIncomingFile?(): Promise<{ name?: string; mime?: string; data?: string } | null>;
  localStatus(endpoints: LocalEndpoint[]): Promise<LocalRuntimeStatus[]>;
  ask(request: Parameters<StudyGuideAi["ask"]>[0]): Promise<boolean>;
  cancel(id: string): Promise<boolean>;
  unload?(): Promise<boolean>;
  pickModel?(): Promise<MobilePluginStatus>;
  selectModel?(request: { path: string }): Promise<MobilePluginStatus>;
  llamaAsk?(request: Record<string, unknown>): Promise<{ ok: boolean; engine?: string; error?: string }>;
  hfSearch?(request: { query: string; maxBytes: number }): Promise<{ ok: boolean; models?: HfPhoneModel[]; error?: string; failedLookups?: number }>;
  hfModel?(request: { id: string }): Promise<HfPhoneFile>;
  download?(request: PhoneDownloadRequest): Promise<MobilePluginStatus>;
  remove?(request: { path: string }): Promise<boolean>;
  visionDescribe(request: VisionDescribeRequest): Promise<VisionDescribeResult>;
  addListener(name: "aiEvent" | "downloadProgress", callback: (event: AiEvent | { percent: number }) => void): Promise<{ remove(): void }>;
  speech?(request: { text: string; model: string }): Promise<{ ok: boolean; text?: string; error?: string }>;
  speak?(request: { text: string; model: string; rate?: number }): Promise<{ ok: boolean; error?: string }>;
  stopSpeech?(): Promise<boolean>;
  listen?(request: { model: string }): Promise<{ ok: boolean; text?: string; error?: string }>;
  startReading?(request: { chunks: { page: number; text: string }[]; start?: number; rate?: number; title?: string }): Promise<ReadingActionResult>;
  pauseReading?(): Promise<ReadingActionResult>;
  resumeReading?(): Promise<ReadingActionResult>;
  stopReading?(): Promise<ReadingActionResult>;
  setReadingRate?(request: { rate: number }): Promise<ReadingActionResult>;
}

export interface ReadingActionResult { ok: boolean; error?: string }

const unavailable = async (): Promise<never> => { throw new Error("Providers are unavailable in this build."); };

const offlineStatus = (): AiStatus => ({
  chatgpt: { connected: false, email: "", name: "", welcomeSeen: true, encrypted: false },
  claude: { installed: false, loggedIn: false },
  agy: { installed: false, loggedIn: false, models: [] },
  gemini: { configured: false },
  openrouter: { configured: false },
  custom: { configured: false, baseUrl: "", hasKey: false },
});

function safeRemoveListener(listener: { remove(): void } | null) {
  if (!listener) return;
  try {
    const result = listener.remove() as unknown;
    if (result && typeof (result as Promise<void>).catch === "function") void (result as Promise<void>).catch(() => {});
  } catch { /* The bridge may already be gone when the panel closes. */ }
}

export function createMobileAi(plugin: MobilePlugin): StudyGuideAi {
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let downloadId = "";
  let downloadBytes = 0;
  const cancelIdleUnload = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
  };
  const scheduleIdleUnload = () => {
    cancelIdleUnload();
    if (!plugin.unload) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void plugin.unload?.().catch(() => {});
    }, MOBILE_IDLE_UNLOAD_MS);
  };
  return {
    status: async () => offlineStatus(),
    signInChatGPT: unavailable,
    signOutChatGPT: unavailable,
    chatgptWelcomeSeen: async () => true,
    chatgptModels: async () => ({ ok: false, error: "Offline app." }),
    recheckClaude: async () => ({ installed: false, loggedIn: false }),
    recheckAgy: async () => ({ installed: false, loggedIn: false, models: [] }),
    openRouterKey: unavailable,
    openRouterModels: async () => ({ ok: false, error: "Offline app." }),
    geminiKey: unavailable,
    geminiModels: async () => ({ ok: false, error: "Offline app." }),
    customEndpoint: unavailable,
    customModels: async () => ({ ok: false, error: "Offline app." }),
    localStatus: async endpoints => runtimeStatuses(await plugin.localStatus(endpoints)),
    offlineCatalog: async () => {
      let installed: PhoneRuntimeModel[] = [];
      let active = "";
      try {
        const status = await plugin.status();
        installed = status?.models ?? [];
        active = status?.active ?? "";
      }
      catch { /* A bridge that is not ready yet simply has no installed models. */ }
      const catalog = PHONE_DOWNLOAD_MODELS.map(model => ({
        id: model.id,
        name: model.name,
        sizeBytes: model.bytes,
        contextTokens: 4096,
        description: "Downloads once, then runs fully offline on this phone.",
        installed: installed.some(entry => /qwen3-0\.6b/i.test(entry.path ?? entry.name) && /\.litertlm$/i.test(entry.path ?? "")),
        selected: !!active && /qwen3-0\.6b/i.test(active) && /\.litertlm$/i.test(active) && /qwen3-0\.6b/i.test(model.id),
      }));
      const seen = new Set(catalog.map(model => model.id));
      for (const model of installed) {
        const id = model.id || model.path || model.name;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const gguf = /\.gguf$/i.test(id);
        catalog.unshift({
          id,
          name: model.name || id,
          sizeBytes: Number(model.bytes) || 0,
          contextTokens: gguf ? PHONE_CONTEXT_TOKENS : 4096,
          description: gguf ? "GGUF · runs on the built-in llama.cpp engine." : "Already on this phone.",
          installed: true,
          selected: !!active && (active === id || active === (model.path ?? "") || active === (model.name ?? "")),
        });
      }
      return catalog;
    },
    offlineSelect: async id => {
      if (!plugin.selectModel) return { ok: true };
      try {
        await plugin.selectModel({ path: id });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "That model couldn't be selected." };
      }
    },
    offlineStatus: () => mobileOfflineStatus(plugin),
    offlineEnsure: async () => {
      if (plugin.offlineEnsure) {
        try {
          const result = await plugin.offlineEnsure();
          if (!result.ok) return { ok: false, error: result.error || "The phone AI runtime is not ready yet." };
          return { ok: true };
        } catch (error) {
          const firstLine = (error instanceof Error ? error.message : "").split("\n")[0].trim();
          const message = firstLine.replace(/^(?:[\w$.]+(?:Exception|Error):\s*)+/, "").trim();
          return { ok: false, error: message || "The phone AI runtime is not ready yet." };
        }
      }
      try {
        const status = await plugin.status();
        if (!Array.isArray(status?.models) || !status.models.length) {
          return { ok: false, error: "Download a model in Models to use Ask AI offline." };
        }
        if (status.models.some(model => model.verified === false)) {
          return { ok: false, error: "The detected model could not be verified. Download it again." };
        }
        if (status.budget?.ok === false) {
          return { ok: false, error: "This phone is low on memory; close other apps and try again." };
        }
        return { ok: true };
      } catch {
        return { ok: false, error: "The phone AI runtime is not ready yet." };
      }
    },
    speechWarm: async () => ({ ok: true }),
    offlineDownload: async (id) => {
      if (!plugin.download) return { ok: false, error: "Model downloads are unavailable in this build." };
      const model = phoneDownloadModel(id);
      downloadId = model.id;
      downloadBytes = model.bytes;
      try {
        await plugin.download({ url: model.url, name: model.name, kind: model.kind,
          paramsB: model.paramsB, quant: model.quant, sha256: model.sha256 });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "The model could not be downloaded." };
      } finally {
        downloadId = "";
        downloadBytes = 0;
      }
    },
    importLocalModel: async () => {
      if (!plugin.pickModel) return { ok: false, error: "Model import is unavailable in this build." };
      try {
        await plugin.pickModel();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "The model could not be imported." };
      }
    },
    offlineCancel: async () => ({ ok: true }),
    offlineRemove: async () => {
      if (!plugin.remove) return { ok: false, error: "Model removal is unavailable in this build." };
      try {
        const status = await plugin.status();
        const chosen = status?.models?.[0];
        if (!chosen) return { ok: true };
        return { ok: await plugin.remove({ path: chosen.path ?? chosen.name ?? "" }) };
      } catch {
        return { ok: false, error: "The model could not be removed." };
      }
    },
    offlineStop: async () => ({ ok: true }),
    onOfflineProgress(callback) {
      if (!plugin.download) return () => {};
      let live = true;
      let handle: { remove(): void } | null = null;
      void plugin.addListener("downloadProgress", event => {
        if (!live) return;
        const percent = Math.min(100, Math.max(0, Number((event as { percent?: number }).percent) || 0));
        const total = downloadBytes || phoneDownloadModel(downloadId).bytes;
        callback({ id: downloadId || phoneDownloadModel().id,
          at: Math.round(total * percent / 100), total,
          phase: percent >= 100 ? "verify" : "download" });
      }).then(listener => {
        if (live) handle = listener;
        else safeRemoveListener(listener);
      }).catch(() => { /* Progress is best effort; the download result is authoritative. */ });
      return () => {
        live = false;
        safeRemoveListener(handle);
        handle = null;
      };
    },
    localRoute: async () => ({ ok: true, names: [] }),
    hfScan: async (query, maxBytes) => {
      if (!plugin.hfSearch) return { ok: false, error: "Model browsing is unavailable here." };
      const trimmed = query?.trim() ?? "";
      const search = !trimmed || trimmed.toLowerCase() === "chat" ? "qwen" : trimmed;
      try {
        const result = await plugin.hfSearch({ query: search, maxBytes: Number(maxBytes) > 0 ? maxBytes! : 4_000_000_000 });
        if (!result.ok) return { ok: false, error: result.error || "Model browsing failed." };
        const failedLookups = Number(result.failedLookups) || 0;
        return {
          ok: true,
          models: (result.models ?? []).map(model => ({
            id: model.id, downloads: Number(model.downloads) || 0,
            size: Number(model.size) || 0, ollamaCompatible: false,
          })),
          ...(failedLookups > 0
            ? { error: `${failedLookups} model${failedLookups === 1 ? "" : "s"} couldn't be checked.` }
            : {}),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "Model browsing failed." };
      }
    },
    hfPull: async (id) => {
      if (!plugin.hfModel || !plugin.download) return { ok: false, error: "Model downloads are unavailable here." };
      try {
        const file = await plugin.hfModel({ id });
        if (!file.ok) return { ok: false, error: file.error || "That model could not be resolved." };
        downloadId = id;
        downloadBytes = file.bytes;
        await plugin.download({ url: file.url, name: file.name, kind: "chat",
          paramsB: file.paramsB, quant: file.quant, sha256: file.sha256 });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "The model could not be downloaded." };
      } finally {
        downloadId = "";
        downloadBytes = 0;
      }
    },
    visionDescribe: request => plugin.visionDescribe(request),
    speak: plugin.speak ? request => plugin.speak!(request) : undefined,
    stopSpeech: plugin.stopSpeech ? () => plugin.stopSpeech!() : undefined,
    listen: plugin.listen ? request => plugin.listen!(request) : undefined,
    startReading: plugin.startReading ? request => plugin.startReading!(request) : undefined,
    pauseReading: plugin.pauseReading ? () => plugin.pauseReading!() : undefined,
    resumeReading: plugin.resumeReading ? () => plugin.resumeReading!() : undefined,
    stopReading: plugin.stopReading ? () => plugin.stopReading!() : undefined,
    setReadingRate: plugin.setReadingRate ? rate => plugin.setReadingRate!({ rate }) : undefined,
    ask: request => {
      cancelIdleUnload();
      if (plugin.llamaAsk && /\.gguf$/i.test(request.model)) {
        const capped = capMobileAsk(request);
        const llamaRequest = {
          id: request.id,
          ggufPath: request.model,
          question: capped.messages.at(-1)?.content ?? "",
          document: capped.document,
          messages: capped.messages,
          nCtx: PHONE_CONTEXT_TOKENS,
          threads: Math.max(2, Math.min(6, navigator.hardwareConcurrency || 4)),
          maxTokens: Math.max(1, Math.min(request.maxOutputTokens ?? PHONE_MAX_OUTPUT_TOKENS, PHONE_MAX_OUTPUT_TOKENS)),
          moeCacheBytes: 0,
        };
        return plugin.llamaAsk(llamaRequest).then(result => {
          if (!result.ok && result.error) throw new Error(result.error);
          return true;
        }).catch(error => {
          scheduleIdleUnload();
          throw error;
        });
      }
      return plugin.ask(capMobileAsk(request)).catch(error => {
        scheduleIdleUnload();
        throw error;
      });
    },
    cancel: id => plugin.cancel(id),
    onEvent(callback) {
      let live = true;
      let handle: { remove(): void } | null = null;
      void plugin.addListener("aiEvent", value => {
        const event = value as AiEvent;
        cancelIdleUnload();
        if (event.type === "done" || event.type === "error") scheduleIdleUnload();
        callback(event);
      }).then(listener => {
        if (live) handle = listener;
        else safeRemoveListener(listener);
      });
      return () => {
        live = false;
        cancelIdleUnload();
        const current = handle;
        handle = null;
        safeRemoveListener(current);
      };
    },
  };
}
