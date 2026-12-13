// Minimal bridge between the studyGuide page and the desktop shell.
const { contextBridge, ipcRenderer, webUtils } = require("electron");
const MIN_OUTPUT_TOKENS = 1024;
const MAX_OUTPUT_TOKENS = 16384;

contextBridge.exposeInMainWorld("studyGuideDesktop", {
  getPrinters: () => ipcRenderer.invoke("studyguide:printers"),
  printSheets: (job) => ipcRenderer.invoke("studyguide:print-sheets", job),
  /** Called with (name, data, note?, token?, notes?) whenever an Office document has been converted or a PDF opened. */
  onOpenFile(callback) {
    const listener = (_e, file) => callback(file.name, new Uint8Array(file.data), file.note ?? undefined, file.token, file.notes ?? undefined, file.pathToken);

    ipcRenderer.on("studyguide:open-file", listener);
    return () => ipcRenderer.removeListener("studyguide:open-file", listener);
  },
  /** Called with the file name when a Word document starts converting, and with a message if it fails. */
  onConverting(callback) {
    const listener = (_e, file) => callback(file.name, file.token);
    ipcRenderer.on("studyguide:converting", listener);
    return () => ipcRenderer.removeListener("studyguide:converting", listener);
  },
  onOpenFailed(callback) {
    const listener = (_e, failure) => callback(failure.message, failure.token);
    ipcRenderer.on("studyguide:open-failed", listener);
    return () => ipcRenderer.removeListener("studyguide:open-failed", listener);
  },
  onTabCommand(callback) {
    const listener = (_e, command) => callback(command);
    ipcRenderer.on("studyguide:tab-command", listener);
    return () => ipcRenderer.removeListener("studyguide:tab-command", listener);
  },
  onMenuCommand(callback) {
    const listener = (_e, command) => callback(command);
    ipcRenderer.on("studyguide:menu-command", listener);
    return () => ipcRenderer.removeListener("studyguide:menu-command", listener);
  },
  setCanPrint: (enabled) => ipcRenderer.send("studyguide:can-print", !!enabled),
  /** Returns the converted PDF and speaker notes to the tab that opened the Office document. */
  openDocument: (file) => ipcRenderer.invoke("studyguide:open-document", webUtils.getPathForFile(file)),
  saveDocument: (pathToken, data) => ipcRenderer.invoke("studyguide:save-document", pathToken, data),

  async pickCourseFolder() {
    const picked = await ipcRenderer.invoke("studyguide:pick-course-folder");
    return picked && { name: picked.name, files: picked.files.map(file => ({ ...file, data: new Uint8Array(file.data) })) };
  },
  ready: () => ipcRenderer.invoke("studyguide:ready"),
  platform: process.platform,
  openDownload: () => ipcRenderer.invoke("studyguide:open-download"),
  downloadOcrModel: (code) => ipcRenderer.invoke("studyguide:download-ocr-model", code),
  /**
   * Downloads a PDF from an http(s) link; resolves to { name, data: Uint8Array }, or null if the user said no
   * or the request was stopped with cancelFetchPdf(id).
   */
  async fetchPdf(url, id) {
    const file = await ipcRenderer.invoke("studyguide:fetch-pdf", url, id);
    if (file.cancelled) return null;
    if (file.error) throw new Error(file.error);
    return { name: file.name, data: new Uint8Array(file.data) };
  },
  cancelFetchPdf: (id) => ipcRenderer.invoke("studyguide:cancel-fetch-pdf", id),
  getAppInfo: () => ipcRenderer.invoke("studyguide:app-info"),
  openInstallation: () => ipcRenderer.invoke("studyguide:open-installation"),
  setTheme: (theme) => ipcRenderer.send("studyguide:theme", theme),
  installUpdate: () => ipcRenderer.send("studyguide:install-update"),
  /** Called with the updater state ({ state, version?, percent?, message? }) now and whenever it changes. */
  onUpdateStatus(callback) {
    const listener = (_e, status) => callback(status);
    ipcRenderer.on("studyguide:update-status-changed", listener);
    ipcRenderer.invoke("studyguide:update-state").then(callback);
    return () => ipcRenderer.removeListener("studyguide:update-status-changed", listener);
  },
  checkForUpdates: () => ipcRenderer.send("studyguide:check-update"),
  getAutoUpdateEnabled: () => ipcRenderer.invoke("studyguide:auto-update-setting"),
  setAutoUpdateEnabled: (enabled) => ipcRenderer.invoke("studyguide:set-auto-update-setting", enabled),
  payments: {
    openCheckout: (url) => ipcRenderer.invoke("studyguide:payments-checkout", url),
  },

  ai: {
    status: () => ipcRenderer.invoke("studyguide:ai-status"),
    signInChatGPT: () => ipcRenderer.invoke("studyguide:ai-chatgpt-signin"),
    signOutChatGPT: () => ipcRenderer.invoke("studyguide:ai-chatgpt-signout"),
    chatgptWelcomeSeen: () => ipcRenderer.invoke("studyguide:ai-chatgpt-welcome-seen"),
    chatgptModels: () => ipcRenderer.invoke("studyguide:ai-chatgpt-models"),
    recheckClaude: () => ipcRenderer.invoke("studyguide:ai-claude-recheck"),
    recheckAgy: () => ipcRenderer.invoke("studyguide:ai-agy-recheck"),
    openRouterKey: (action, key) => ipcRenderer.invoke("studyguide:ai-router-key", action, key),
    openRouterModels: () => ipcRenderer.invoke("studyguide:ai-router-models"),
    geminiKey: (action, key) => ipcRenderer.invoke("studyguide:ai-gemini-key", action, key),
    geminiModels: () => ipcRenderer.invoke("studyguide:ai-gemini-models"),
    customEndpoint: (action, input) => ipcRenderer.invoke("studyguide:ai-custom-endpoint", action, input),
    customModels: () => ipcRenderer.invoke("studyguide:ai-custom-models"),
    webSearchConfig: (action, input) => ipcRenderer.invoke("studyguide:web-search-config", action, input),
    localStatus: (endpoints) => ipcRenderer.invoke("studyguide:ai-local-status", endpoints),
    speechStatus: () => ipcRenderer.invoke("studyguide:speech-status"),

    speechDownload: (kind) => ipcRenderer.invoke("studyguide:speech-download", kind),
    speechCancel: () => ipcRenderer.invoke("studyguide:speech-cancel"),
    speechRemove: (kind) => ipcRenderer.invoke("studyguide:speech-remove", kind),
    speechStop: () => ipcRenderer.invoke("studyguide:speech-stop"),
    speechWarm: (kind) => ipcRenderer.invoke("studyguide:speech-warm", kind),
    transcribe: (wav) => ipcRenderer.invoke("studyguide:speech-transcribe", wav),
    speakText: (text) => ipcRenderer.invoke("studyguide:speech-speak", text),
    onSpeechProgress(callback) {
      const listener = (_e, progress) => callback(progress);
      ipcRenderer.on("studyguide:speech-progress", listener);
      return () => ipcRenderer.removeListener("studyguide:speech-progress", listener);
    },
    offlineCatalog: () => ipcRenderer.invoke("studyguide:offline-catalog"),
    offlineSelect: (id) => ipcRenderer.invoke("studyguide:offline-select", id),
    offlineStatus: () => ipcRenderer.invoke("studyguide:offline-status"),
    offlineEnsure: () => ipcRenderer.invoke("studyguide:offline-ensure"),
    offlineDownload: (id) => ipcRenderer.invoke("studyguide:offline-download", id),
    offlineCancel: () => ipcRenderer.invoke("studyguide:offline-cancel"),
    offlineRemove: () => ipcRenderer.invoke("studyguide:offline-remove"),
    offlineStop: () => ipcRenderer.invoke("studyguide:offline-stop"),
    visionDescribe: (request) => ipcRenderer.invoke("studyguide:vision-describe", request),
    localRoute: (request) => ipcRenderer.invoke("studyguide:local-route", request),
    hfScan: (query, maxBytes) => ipcRenderer.invoke("studyguide:hf-scan", query, maxBytes),
    hfPull: (id) => ipcRenderer.invoke("studyguide:hf-pull", id),
    ask: (request) => ipcRenderer.invoke("studyguide:ai-ask", {
      ...request,
      ...(Number.isSafeInteger(request?.maxOutputTokens)
        ? { maxOutputTokens: Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, request.maxOutputTokens)) } : {}),
    }),
    cancel: (id) => ipcRenderer.invoke("studyguide:ai-cancel", id),
    /** Called with { id, type: "delta" | "done" | "error" | "notice", text?, message?, code?, link? } for every answer. */
    onEvent(callback) {
      const listener = (_e, event) => callback(event);
      ipcRenderer.on("studyguide:ai-event", listener);
      return () => ipcRenderer.removeListener("studyguide:ai-event", listener);
    },
    onOfflineProgress(callback) {
      const listener = (_e, progress) => callback(progress);
      ipcRenderer.on("studyguide:offline-progress", listener);
      return () => ipcRenderer.removeListener("studyguide:offline-progress", listener);
    },
  },
});
