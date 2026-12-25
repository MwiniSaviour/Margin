interface UpdateStatus {
  state: "idle" | "unsupported" | "checking" | "latest" | "available" | "downloading" | "ready" | "error";
  version?: string;
  percent?: number;
  message?: string;
  checkedAt?: number;
}

interface SlideNote { page: number; text: string }

// Present only when studyGuide runs as the desktop app (see electron/preload.cjs).
interface StudyGuideDesktop {
  getPrinters(): Promise<{ name: string; displayName: string; isDefault: boolean }[]>;
  printSheets(job: { images: string[]; paper: "Letter" | "A4" | "Legal"; landscape: boolean; dpi: 150 | 300 | 600;
    copies: number; printer: string; booklet: boolean }): Promise<{ ok: boolean; error?: string }>;
  /** `note` says where a converted Word document's PDF was saved. */
  onOpenFile(callback: (name: string, data: Uint8Array, note?: string, token?: string, notes?: SlideNote[], pathToken?: string) => void): () => void;

  onConverting(callback: (name: string, token: string) => void): () => void;
  onOpenFailed(callback: (message: string, token: string) => void): () => void;
  onTabCommand(callback: (command: "new" | "close" | "next" | "previous") => void): () => void;
  onMenuCommand(callback: (command: "print") => void): () => void;
  setCanPrint(enabled: boolean): void;
  openDocument(file: File): Promise<{ name: string; data: Uint8Array; note?: string; notes?: SlideNote[] }>;
  saveDocument(pathToken: string, data: Uint8Array): Promise<{ ok: boolean; error?: string }>;

  pickCourseFolder(): Promise<{
    name: string;
    files: { name: string; path: string; data: Uint8Array; notes?: SlideNote[]; converted?: boolean }[];
  } | null>;
  ready(): Promise<boolean>;
  /** Null when the user declines to open an address on their computer or local network, or the request is stopped. */
  fetchPdf(url: string, id: string): Promise<{ name: string; data: Uint8Array } | null>;
  /** Stops the fetchPdf request that was started with this id (it then resolves to null). */
  cancelFetchPdf(id: string): Promise<boolean>;
  getAppInfo(): Promise<{ version: string; mode: "development" | "portable" | "installed" | "appimage" | "package"; location: string; platform: string;
    /** True when updates are announced with a download link instead of installed (unsigned macOS builds). */
    notifyOnly: boolean }>;
  /** "win32", "darwin", or "linux". */
  platform: string;
  /** Opens the releases page (macOS, where updates are downloaded manually). */
  openDownload(): Promise<void>;
  downloadOcrModel(code: string): Promise<Uint8Array<ArrayBuffer>>;
  openInstallation(): Promise<string>;
  setTheme(theme: string): void;
  installUpdate(): void;
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
  checkForUpdates(): void;
  getAutoUpdateEnabled(): Promise<boolean>;
  setAutoUpdateEnabled(enabled: boolean): Promise<boolean>;
  payments?: { openCheckout(url: string): Promise<{ ok: boolean }> };
  ai: StudyGuideAi;
}

interface AgyStatus {
  installed: boolean;
  loggedIn: boolean;
  version?: string;
  models: { id: string; name: string }[];
}

interface AiStatus {
  agy?: AgyStatus;
  gemini: { configured: boolean };
  openrouter: { configured: boolean };
  custom: CustomEndpointStatus;
  webSearch?: WebSearchStatus;
  chatgpt: { connected: boolean; email: string; name: string; welcomeSeen: boolean; encrypted: boolean };
  claude: { installed: boolean; loggedIn: boolean; version?: string; subscription?: boolean; authMethod?: string };
}

interface LocalEndpoint { kind: "ollama" | "llama-server"; baseUrl: string }
interface LocalModel { id: string; name: string; bytes: number; source: "ollama" | "llama-server" | "phone"; contextTokens?: number }
interface LocalRuntimeStatus { kind: "ollama" | "llama-server"; baseUrl: string; ok: boolean; models: LocalModel[]; error?: string }
interface SpeechModelStatus {
  kind: "asr" | "tts";
  id: string;
  name: string;
  license: string;
  source: string;
  installed: boolean;
  state: "missing" | "ready" | "damaged";
  bytes: number;
  totalBytes: number;
}
interface OfflineCatalogModel {
  id: string;
  name: string;
  sizeBytes: number;
  contextTokens: number;
  description?: string;
  installed: boolean;
  selected: boolean;
}

interface OfflineRuntimeStatus {
  totalRamBytes: number;
  selectedModel?: string;
  modelUnavailableReason?: string;
  prepared?: boolean;
  /** True when the cached engine is missing or stale and needs preparing again. */
  needsPrepare?: boolean;
  verified?: boolean;
  backend?: string;
  /** Backend whose probe failed before the engine fell back to CPU. */
  probeBackend?: string;
  /** Short reason the preferred backend could not be used. */
  probeError?: string;
  probeTimedOut?: boolean;
  probeFailures?: { backend: string; error?: string; timedOut?: boolean }[];
  /** Measured during prepare(); absent until the runtime has reported a decode rate. */
  decodeTokensPerSecond?: number;
  /** Time to the first streamed token measured during prepare(), in seconds. */
  timeToFirstTokenSeconds?: number;
  model: { id: string; name: string; sizeBytes: number; contextTokens: number; license: string } | null;
  installed: boolean;
  modelState: "missing" | "ready" | "damaged" | "idle" | "downloading" | "resuming" | "verifying" | "error";
  partialBytes?: number;
  runtimeError?: string;
  runtime: { state: string; baseUrl: string; token: string; modelPath: string; contextTokens?: number; error: string };
}

interface ReadingActionResult { ok: boolean; error?: string }
interface VisionDescribeResult { ok: boolean; text?: string; error?: string }
interface VisionDescribeRequest { baseUrl: string; model: string; image: string; bytes?: number; question?: string }

interface AiMessage {
  role: "user" | "assistant";
  content: string;
  context?: { text: string; page: number };
}

interface WebSearchStatus { configured: boolean; baseUrl: string; hasKey: boolean }
interface WebSource { title: string; url: string; snippet: string }
type WebSearchMode = "off" | "endpoint" | "native";

interface AiEvent {
  id: string;
  type: "delta" | "done" | "error" | "reading" | "notice";
  text?: string;
  message?: string;
  code?: string;
  link?: string;
  index?: number;
  page?: number;
  playing?: boolean;
  wordStart?: number;
  wordEnd?: number;
}

interface StudyGuideAi {
  status(): Promise<AiStatus>;
  signInChatGPT(): Promise<{ ok: boolean; status?: AiStatus["chatgpt"]; error?: string }>;
  signOutChatGPT(): Promise<AiStatus["chatgpt"]>;
  chatgptWelcomeSeen(): Promise<boolean>;
  chatgptModels(): Promise<{ ok: boolean; models?: { id: string; name: string }[]; error?: string; code?: string }>;
  recheckClaude(): Promise<AiStatus["claude"]>;
  recheckAgy(): Promise<AgyStatus>;
  openRouterKey(action: "save" | "check" | "remove", key?: string): Promise<{ ok: boolean; configured?: boolean; error?: string }>;
  openRouterModels(): Promise<{ ok: boolean; models?: OpenRouterModel[]; error?: string }>;
  geminiKey(action: "save" | "check" | "remove", key?: string): Promise<{ ok: boolean; configured?: boolean; error?: string }>;
  geminiModels(): Promise<{ ok: boolean; models?: OpenRouterModel[]; error?: string }>;
  customEndpoint(action: "save" | "check" | "remove", input?: { baseUrl: string; key: string }): Promise<{ ok: boolean; status?: CustomEndpointStatus; error?: string }>;
  customModels(): Promise<{ ok: boolean; models?: OpenRouterModel[]; error?: string }>;
  webSearchConfig?(action: "save" | "check" | "remove", input?: { baseUrl: string; key: string }): Promise<{ ok: boolean; status?: WebSearchStatus; sources?: WebSource[]; error?: string }>;
  localStatus(endpoints: LocalEndpoint[]): Promise<LocalRuntimeStatus[]>;
  speechStatus?(): Promise<{ asr: SpeechModelStatus | null; tts: SpeechModelStatus | null }>;

  speechDownload?(kind: "asr" | "tts"): Promise<{ ok: boolean; error?: string }>;
  speechCancel?(): Promise<{ ok: boolean }>;
  speechRemove?(kind: "asr" | "tts"): Promise<{ ok: boolean; error?: string }>;
  speechStop?(): Promise<{ ok: boolean }>;
  speechWarm?(kind?: "asr" | "tts" | "both"): Promise<ReadingActionResult>;
  transcribe?(wav: string): Promise<{ ok: boolean; text?: string; error?: string }>;
  speakText?(text: string): Promise<{ ok: boolean; audio?: string; mime?: string; error?: string }>;
  onSpeechProgress?(callback: (progress: { kind: "asr" | "tts"; file: string; at: number; total: number }) => void): () => void;
  offlineCatalog(): Promise<OfflineCatalogModel[]>;
  offlineSelect(id: string): Promise<ReadingActionResult>;
  offlineStatus(): Promise<OfflineRuntimeStatus>;
  offlineEnsure?(): Promise<{ ok: boolean; error?: string }>;
  importLocalModel?(): Promise<{ ok: boolean; error?: string }>;
  offlineDownload(id?: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  offlineCancel(): Promise<{ ok: boolean }>;
  offlineRemove(): Promise<{ ok: boolean }>;
  offlineStop(): Promise<{ ok: boolean }>;
  onOfflineProgress(callback: (progress: { id: string; at: number; total: number; phase?: "download" | "resume" | "verify"; error?: string }) => void): () => void;
  visionDescribe(request: VisionDescribeRequest): Promise<VisionDescribeResult>;
  speak?(request: { text: string; model: string; rate?: number }): Promise<{ ok: boolean; error?: string }>;
  stopSpeech?(): Promise<boolean>;
  listen?(request: { model: string }): Promise<{ ok: boolean; text?: string; error?: string }>;
  startReading?(request: { chunks: { page: number; text: string }[]; start?: number; rate?: number; title?: string }): Promise<ReadingActionResult>;
  pauseReading?(): Promise<ReadingActionResult>;
  resumeReading?(): Promise<ReadingActionResult>;
  stopReading?(): Promise<ReadingActionResult>;
  setReadingRate?(rate: number): Promise<ReadingActionResult>;
  localRoute(request: { baseUrl: string; model: string; question: string; documents: { id: string; name: string }[] }): Promise<{ ok: boolean; names?: string[]; error?: string }>;
  hfScan(query: string, maxBytes?: number): Promise<{ ok: boolean; models?: { id: string; downloads: number; size: number; ollamaCompatible: boolean }[]; error?: string }>;
  hfPull(id: string): Promise<{ ok: boolean; error?: string }>;
  ask(request: { id: string; provider: "chatgpt" | "claude" | "agy" | "gemini" | "openrouter" | "custom" | "local" | "bundled"; model: string; baseUrl?: string; bytes?: number; contextTokens?: number; maxOutputTokens?: number;
    /** Data URL of the selected image region (data:image/...;base64). Only Gemini, OpenRouter and custom endpoints can inspect it. */
    image?: string; document: { name: string; text: string; truncated: boolean; recognized: boolean;
      /** A bounded, already-ranked evidence pack: providers must not discard or reselect its passages. */
      contextPack?: boolean;
      /** Use the short local-model instruction set to fit small context windows. */
      localCompact?: boolean;
      /** Study activity requested by the renderer; removed from the reference text by the prompt builder. */
      responseFormat?:
        | { kind: "test" | "fill" | "definitions" | "mindmap" | "puzzle"; count: number }
        | { kind: "exam"; mode: "quiz" | "exam"; examType: "basic" | "standard"; count: number }
        | { kind: "exam-repair"; mode: "quiz" | "exam"; examType: "basic" | "standard"; count: number }
        | { kind: "score"; questionId: string; rubricId: "coem" | "theory-short" | "drawing-biology" | "drawing-technical" | "drawing-general" } };
    messages: AiMessage[];
    /** Web search is ignored for local models. Native mode works only with the Gemini API key provider. */
    webSearch?: { mode: WebSearchMode; query?: string } }): Promise<boolean>;
  /** Optional llama.cpp fallback: only used when a GGUF path is supplied. Default answers still use ask(). */
  llamaAsk?(request: { id: string; ggufPath: string; question?: string; document?: { name: string; text: string }; messages?: AiMessage[];
    nCtx?: number; threads?: number; maxTokens?: number }): Promise<{ ok: boolean; engine?: string; error?: string }>;
  cancel(id: string): Promise<boolean>;
  onEvent(callback: (event: AiEvent) => void): () => void;
}

interface OpenRouterModel { id: string; name: string; contextLength: number | null }

interface CustomEndpointStatus { configured: boolean; baseUrl: string; hasKey: boolean }

interface Window {
  studyGuideDesktop?: StudyGuideDesktop;
}
