// Minimal bridge between the Margin page and the desktop shell.
const { contextBridge, ipcRenderer, webUtils } = require("electron");
const MIN_OUTPUT_TOKENS = 1024;
const MAX_OUTPUT_TOKENS = 16384;

contextBridge.exposeInMainWorld("marginDesktop", {
  getPrinters: () => ipcRenderer.invoke("margin:printers"),
  completeMigration: () => ipcRenderer.invoke("margin:migration-complete"),
  printSheets: (job) => ipcRenderer.invoke("margin:print-sheets", job),
  /** Called with (name, data, note?, token?, notes?) whenever an Office document has been converted or a PDF opened. */
  onOpenFile(callback) {
    const listener = (_e, file) => callback(file.name, new Uint8Array(file.data), file.note ?? undefined, file.token, file.notes ?? undefined, file.pathToken);

    ipcRenderer.on("margin:open-file", listener);
    return () => ipcRenderer.removeListener("margin:open-file", listener);
  },
  /** Called with the file name when a Word document starts converting, and with a message if it fails. */
  onConverting(callback) {
    const listener = (_e, file) => callback(file.name, file.token);
    ipcRenderer.on("margin:converting", listener);
    return () => ipcRenderer.removeListener("margin:converting", listener);
  },
  onOpenFailed(callback) {
    const listener = (_e, failure) => callback(failure.message, failure.token);
    ipcRenderer.on("margin:open-failed", listener);
    return () => ipcRenderer.removeListener("margin:open-failed", listener);
  },
  onTabCommand(callback) {
    const listener = (_e, command) => callback(command);
    ipcRenderer.on("margin:tab-command", listener);
    return () => ipcRenderer.removeListener("margin:tab-command", listener);
  },
  onMenuCommand(callback) {
    const listener = (_e, command) => callback(command);
    ipcRenderer.on("margin:menu-command", listener);
    return () => ipcRenderer.removeListener("margin:menu-command", listener);
  },
  setCanPrint: (enabled) => ipcRenderer.send("margin:can-print", !!enabled),
  /** Returns the converted PDF and speaker notes to the tab that opened the Office document. */
  openDocument: (file) => ipcRenderer.invoke("margin:open-document", webUtils.getPathForFile(file)),
  saveDocument: (pathToken, data) => ipcRenderer.invoke("margin:save-document", pathToken, data),

  async pickCourseFolder() {
    const picked = await ipcRenderer.invoke("margin:pick-course-folder");
    return picked && { name: picked.name, files: picked.files.map(file => ({ ...file, data: new Uint8Array(file.data) })) };
  },
  ready: () => ipcRenderer.invoke("margin:ready"),
  platform: process.platform,
  openDownload: () => ipcRenderer.invoke("margin:open-download"),
  downloadOcrModel: (code) => ipcRenderer.invoke("margin:download-ocr-model", code),
  /**
   * Downloads a PDF from an http(s) link; resolves to { name, data: Uint8Array }, or null if the user said no
   * or the request was stopped with cancelFetchPdf(id).
   */
  async fetchPdf(url, id) {
    const file = await ipcRenderer.invoke("margin:fetch-pdf", url, id);
    if (file.cancelled) return null;
    if (file.error) throw new Error(file.error);
    return { name: file.name, data: new Uint8Array(file.data) };
  },
  cancelFetchPdf: (id) => ipcRenderer.invoke("margin:cancel-fetch-pdf", id),
  getAppInfo: () => ipcRenderer.invoke("margin:app-info"),
  openInstallation: () => ipcRenderer.invoke("margin:open-installation"),
  setTheme: (theme) => ipcRenderer.send("margin:theme", theme),
  installUpdate: () => ipcRenderer.send("margin:install-update"),
  /** Called with the updater state ({ state, version?, percent?, message? }) now and whenever it changes. */
  onUpdateStatus(callback) {
    const listener = (_e, status) => callback(status);
    ipcRenderer.on("margin:update-status-changed", listener);
    ipcRenderer.invoke("margin:update-state").then(callback);
    return () => ipcRenderer.removeListener("margin:update-status-changed", listener);
  },
  checkForUpdates: () => ipcRenderer.send("margin:check-update"),
  getAutoUpdateEnabled: () => ipcRenderer.invoke("margin:auto-update-setting"),
  setAutoUpdateEnabled: (enabled) => ipcRenderer.invoke("margin:set-auto-update-setting", enabled),
  payments: {
    openCheckout: (url) => ipcRenderer.invoke("margin:payments-checkout", url),
  },

  ai: {
    status: () => ipcRenderer.invoke("margin:ai-status"),
    signInChatGPT: () => ipcRenderer.invoke("margin:ai-chatgpt-signin"),
    signOutChatGPT: () => ipcRenderer.invoke("margin:ai-chatgpt-signout"),
    chatgptWelcomeSeen: () => ipcRenderer.invoke("margin:ai-chatgpt-welcome-seen"),
    chatgptModels: () => ipcRenderer.invoke("margin:ai-chatgpt-models"),
    recheckClaude: () => ipcRenderer.invoke("margin:ai-claude-recheck"),
    recheckAgy: () => ipcRenderer.invoke("margin:ai-agy-recheck"),
    openRouterKey: (action, key) => ipcRenderer.invoke("margin:ai-router-key", action, key),
    openRouterModels: () => ipcRenderer.invoke("margin:ai-router-models"),
    geminiKey: (action, key) => ipcRenderer.invoke("margin:ai-gemini-key", action, key),
    geminiModels: () => ipcRenderer.invoke("margin:ai-gemini-models"),
    customEndpoint: (action, input) => ipcRenderer.invoke("margin:ai-custom-endpoint", action, input),
    customModels: () => ipcRenderer.invoke("margin:ai-custom-models"),
    webSearchConfig: (action, input) => ipcRenderer.invoke("margin:web-search-config", action, input),
    localStatus: (endpoints) => ipcRenderer.invoke("margin:ai-local-status", endpoints),
    speechStatus: () => ipcRenderer.invoke("margin:speech-status"),

    speechDownload: (kind) => ipcRenderer.invoke("margin:speech-download", kind),
    speechCancel: () => ipcRenderer.invoke("margin:speech-cancel"),
    speechRemove: (kind) => ipcRenderer.invoke("margin:speech-remove", kind),
    speechStop: () => ipcRenderer.invoke("margin:speech-stop"),
    speechWarm: (kind) => ipcRenderer.invoke("margin:speech-warm", kind),
    transcribe: (wav) => ipcRenderer.invoke("margin:speech-transcribe", wav),
    speakText: (text) => ipcRenderer.invoke("margin:speech-speak", text),
    onSpeechProgress(callback) {
      const listener = (_e, progress) => callback(progress);
      ipcRenderer.on("margin:speech-progress", listener);
      return () => ipcRenderer.removeListener("margin:speech-progress", listener);
    },
    offlineCatalog: () => ipcRenderer.invoke("margin:offline-catalog"),
    offlineSelect: (id) => ipcRenderer.invoke("margin:offline-select", id),
    offlineStatus: () => ipcRenderer.invoke("margin:offline-status"),
    offlineEnsure: () => ipcRenderer.invoke("margin:offline-ensure"),
    offlineDownload: (id) => ipcRenderer.invoke("margin:offline-download", id),
    offlineCancel: () => ipcRenderer.invoke("margin:offline-cancel"),
    offlineRemove: () => ipcRenderer.invoke("margin:offline-remove"),
    offlineStop: () => ipcRenderer.invoke("margin:offline-stop"),
    visionDescribe: (request) => ipcRenderer.invoke("margin:vision-describe", request),
    localRoute: (request) => ipcRenderer.invoke("margin:local-route", request),
    hfScan: (query, maxBytes) => ipcRenderer.invoke("margin:hf-scan", query, maxBytes),
    hfPull: (id) => ipcRenderer.invoke("margin:hf-pull", id),
    ask: (request) => ipcRenderer.invoke("margin:ai-ask", {
      ...request,
      ...(Number.isSafeInteger(request?.maxOutputTokens)
        ? { maxOutputTokens: Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, request.maxOutputTokens)) } : {}),
    }),
    cancel: (id) => ipcRenderer.invoke("margin:ai-cancel", id),
    /** Called with { id, type: "delta" | "done" | "error" | "notice", text?, message?, code?, link? } for every answer. */
    onEvent(callback) {
      const listener = (_e, event) => callback(event);
      ipcRenderer.on("margin:ai-event", listener);
      return () => ipcRenderer.removeListener("margin:ai-event", listener);
    },
    onOfflineProgress(callback) {
      const listener = (_e, progress) => callback(progress);
      ipcRenderer.on("margin:offline-progress", listener);
      return () => ipcRenderer.removeListener("margin:offline-progress", listener);
    },
  },
});
