// Shared by the Ask AI panel and Settings: the providers' pages, and the ChatGPT sign-in flow.
import { readSetting, writeSetting } from "./preferences";

export const PROVIDERS = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", openrouter: "OpenRouter", custom: "Custom endpoint" } as const;
export type AiProvider = keyof typeof PROVIDERS;
export type GeminiMode = "agy" | "api";
export type AiMode = "offline" | "online";
export { type WebSearchMode } from "./webSearch";
export interface LocalEndpoint { kind: "ollama" | "llama-server"; baseUrl: string }

const DEFAULT_ENDPOINTS: LocalEndpoint[] = [
  { kind: "ollama", baseUrl: "http://127.0.0.1:11434" },
];

function validLocalEndpoint(value: unknown): value is LocalEndpoint {
  if (!value || typeof value !== "object") return false;
  const { kind, baseUrl } = value as Partial<LocalEndpoint>;
  if (kind !== "ollama" && kind !== "llama-server") return false;
  if (typeof baseUrl !== "string" || baseUrl.length > 512) return false;
  try {
    const url = new URL(baseUrl);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      && !url.search && !url.hash && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch { return false; }
}

export function savedProvider(): AiProvider {
  const saved = readSetting("studyguide:ai-provider");
  return saved && Object.hasOwn(PROVIDERS, saved) ? saved as AiProvider : "chatgpt";
}

export function savedGeminiMode(): GeminiMode {
  return readSetting("studyguide:ai-gemini-mode") === "api" ? "api" : "agy";
}

// Storage events reach the other document tabs. The local event updates the panel beside Settings.
export const AI_PREFERENCES = "studyguide:ai-preferences";
export function subscribeAiPreferences(listener: () => void) {
  const sync = (event: StorageEvent) => { if (!event.key || event.key.startsWith("studyguide:ai-")) listener(); };
  window.addEventListener("storage", sync);
  window.addEventListener(AI_PREFERENCES, listener);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener(AI_PREFERENCES, listener);
  };
}
export function saveAiPreference(name: string, value: string) {
  writeSetting(name, value);
  window.dispatchEvent(new Event(AI_PREFERENCES));
}

export function savedMode(): AiMode {
  return readSetting("studyguide:ai-mode") === "online" ? "online" : "offline";
}

export function saveMode(mode: AiMode) {
  saveAiPreference("studyguide:ai-mode", mode);
}

export const MAX_OUTPUT_KEY = "studyguide:ai-max-output";
export const DEFAULT_MAX_OUTPUT = 4096;
export const MIN_MAX_OUTPUT = 1024;
export const MAX_MAX_OUTPUT = 16_384;

export function savedMaxOutputTokens(): number {
  const saved = readSetting(MAX_OUTPUT_KEY);
  if (!saved?.trim()) return DEFAULT_MAX_OUTPUT;
  const value = Number(saved);
  if (!Number.isFinite(value)) return DEFAULT_MAX_OUTPUT;
  return Math.min(MAX_MAX_OUTPUT, Math.max(MIN_MAX_OUTPUT, Math.round(value)));
}

export function savedWebSearchMode(): WebSearchMode {
  const saved = readSetting("studyguide:web-search-mode");
  return saved === "endpoint" || saved === "native" ? saved : "off";
}

export function saveWebSearchMode(mode: WebSearchMode) {
  saveAiPreference("studyguide:web-search-mode", mode);
}

export function savedVisionModel(): string {
  return readSetting("studyguide:ai-vision-model") ?? "";
}

export function saveVisionModel(model: string) {
  saveAiPreference("studyguide:ai-vision-model", model);
}

export function savedVisionEnabled(): boolean {
  return readSetting("studyguide:ai-vision-enabled") === "true";
}

export function saveVisionEnabled(enabled: boolean) {
  saveAiPreference("studyguide:ai-vision-enabled", enabled ? "true" : "false");
}

export function savedLocalEndpoints(): LocalEndpoint[] {
  const raw = readSetting("studyguide:ai-local-endpoints");
  if (!raw) return DEFAULT_ENDPOINTS.map(endpoint => ({ ...endpoint }));
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_ENDPOINTS.map(endpoint => ({ ...endpoint }));
    return parsed.filter(validLocalEndpoint).map(endpoint => ({ kind: endpoint.kind, baseUrl: new URL(endpoint.baseUrl).origin }));
  } catch { return DEFAULT_ENDPOINTS.map(endpoint => ({ ...endpoint })); }
}

export function saveLocalEndpoints(endpoints: LocalEndpoint[]) {
  saveAiPreference("studyguide:ai-local-endpoints", JSON.stringify(endpoints.filter(validLocalEndpoint)));
}

export interface LocalModelChoice { id: string; name: string; baseUrl: string; bytes: number; contextTokens?: number }

const LOCAL_MODEL_KEY = "studyguide:local-model";
let localModelRaw: string | null = null;
let localModelChoice: LocalModelChoice | null = null;

function validLocalModel(value: unknown): value is LocalModelChoice {
  if (!value || typeof value !== "object") return false;
  const { id, name, baseUrl, bytes, contextTokens } = value as Partial<LocalModelChoice>;
  return typeof id === "string" && id.length > 0 && id.length <= 512
    && typeof name === "string" && name.length > 0 && name.length <= 200
    && typeof baseUrl === "string" && baseUrl.length <= 512
    && typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0
    && (contextTokens === undefined || (Number.isSafeInteger(contextTokens) && contextTokens >= 1024));
}

/** Stable snapshot for useSyncExternalStore: the same choice object until the stored string changes. */
export function savedLocalModel(): LocalModelChoice | null {
  const raw = readSetting(LOCAL_MODEL_KEY);
  if (raw === localModelRaw) return localModelChoice;
  localModelRaw = raw;
  if (!raw) return localModelChoice = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return localModelChoice = validLocalModel(parsed) ? parsed : null;
  } catch { return localModelChoice = null; }
}

export function saveLocalModel(choice: LocalModelChoice | null) {
  saveAiPreference(LOCAL_MODEL_KEY, choice ? JSON.stringify(choice) : "");
}

export const USAGE_URL = "https://chatgpt.com/settings/usage";
export const CLAUDE_CODE_URL = "https://claude.com/claude-code";
export const AGY_URL = "https://antigravity.google/docs/getting-started";
export const GEMINI_KEYS_URL = "https://aistudio.google.com/apikey";

/** Runs the ChatGPT sign-in (it opens the browser); resolves once it's over with the refreshed status. */
export async function signInChatGPT(ai: StudyGuideAi): Promise<{ status: AiStatus; error: string | null }> {
  const result = await ai.signInChatGPT();
  return { status: await ai.status(), error: result.ok ? null : result.error ?? "ChatGPT sign-in failed." };
}
