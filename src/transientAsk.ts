import { savedGeminiMode, savedLocalEndpoints, savedLocalModel, savedMode, savedProvider, type AiProvider } from "./ai";
import { readSetting } from "./preferences";

/** Enter sends. Shift+Enter keeps the newline, and an IME composition never sends. */
export function sendsQuickMessage(key: string, shiftKey: boolean, isComposing: boolean) {
  return key === "Enter" && !shiftKey && !isComposing;
}

export interface TransientAskTarget {
  mode: "offline" | "online";
  provider: "local" | "agy" | AiProvider;
  model: string;
  baseUrl?: string;
  contextTokens?: number;
}

/** Resolve the learner's saved AI runtime and model without changing their full-chat settings. */
export async function resolveTransientAsk(
  ai: StudyGuideAi,
  stillCurrent: () => boolean = () => true,
): Promise<TransientAskTarget | null> {
  const mode = savedMode();
  if (mode === "offline") {
    const statuses = await ai.localStatus(savedLocalEndpoints());
    if (!stillCurrent()) return null;
    const available = statuses
      .filter(status => status.ok)
      .flatMap(status => status.models.map(modelInfo => ({ ...modelInfo, baseUrl: status.baseUrl })));
    const saved = savedLocalModel();
    const found = (saved && available.find(entry => entry.id === saved.id && entry.baseUrl === saved.baseUrl))
      ?? available[0];
    if (!found) throw new Error("No local model is available.");
    if (found.baseUrl === "phone" && ai.offlineEnsure) {
      const ensured = await ai.offlineEnsure();
      if (!stillCurrent()) return null;
      if (!ensured.ok) throw new Error(ensured.error || "The phone AI runtime is not ready yet.");
    }
    return {
      mode,
      provider: "local",
      model: found.id,
      baseUrl: found.baseUrl,
      contextTokens: found.contextTokens,
    };
  }
  const saved = savedProvider();
  const provider = saved === "gemini" && savedGeminiMode() === "agy" ? "agy" : saved;
  return {
    mode,
    provider,
    model: readSetting(`studyguide:ai-model:${provider}`) ?? "",
  };
}

export interface TransientStreamHandlers {
  onDelta(text: string): void;
  onError(message: string): void;
  onDone(): void;
}

export interface TransientStream {
  id: string;
  cancel(): void;
}

/** Listen only for this request's events, then release the listener when it settles or stops. */
export function startTransientAsk(
  ai: StudyGuideAi,
  request: Omit<Parameters<StudyGuideAi["ask"]>[0], "id">,
  handlers: TransientStreamHandlers,
  id = crypto.randomUUID(),
): TransientStream {
  let settled = false;
  let off = () => {};
  const finish = () => {
    if (settled) return;
    settled = true;
    off();
  };
  off = ai.onEvent(event => {
    if (event.id !== id) return;
    if (event.type === "delta") {
      handlers.onDelta(event.text ?? "");
      return;
    }
    if (event.type === "error") {
      finish();
      handlers.onError(event.message || "Couldn't answer.");
      return;
    }
    if (event.type === "done") {
      finish();
      handlers.onDone();
    }
  });
  const fail = (error: unknown) => {
    if (settled) return;
    finish();
    handlers.onError(error instanceof Error ? error.message : typeof error === "string" ? error : "Couldn't answer.");
  };
  let pending: Promise<boolean>;
  try {
    pending = ai.ask({ ...request, id });
  } catch (error) {
    fail(error);
    return { id, cancel() {} };
  }
  void pending.then(ok => {
    if (ok === false) fail("Couldn't answer.");
  }, fail);
  return {
    id,
    cancel() {
      if (settled) return;
      settled = true;
      off();
      void Promise.resolve(ai.cancel(id)).catch(() => {});
    },
  };
}
