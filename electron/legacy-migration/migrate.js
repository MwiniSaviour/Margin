(function () {
  const LEGACY_ORIGIN = "app://studyguide";
  const LEGACY_PREFIX = "studyguide";
  const NEW_PREFIX = "margin";
  const BATCH_SIZE = 20;
  const statusEl = document.getElementById("status");
  const retryEl = document.getElementById("retry");
  const legacyWindow = window.open(`${LEGACY_ORIGIN}/__margin-migrate-legacy.html`, "margin-legacy-migration", "popup,width=320,height=120");
  const connections = new Map();
  let chain = Promise.resolve();
  let finished = false;

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function fail(error) {
    if (finished) return;
    finished = true;
    setStatus(`Margin couldn't move your existing library. Your original data is still untouched. ${error?.message ?? ""}`.trim());
    if (retryEl) {
      retryEl.hidden = false;
      retryEl.onclick = () => location.reload();
    }
  }

  function post(message) {
    legacyWindow?.postMessage(message, "*");
  }

  function deleteDatabase(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error("Couldn't clear the new library."));
      request.onblocked = () => reject(new Error("The new library is still open. Restart Margin and try again."));
    });
  }

  function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Couldn't save the moved library."));
      transaction.onabort = () => reject(transaction.error || new Error("Couldn't save the moved library."));
    });
  }

  async function createDatabase(message) {
    await deleteDatabase(message.newName);
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(message.newName, message.version);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of message.stores) {
          const options = {};
          if (store.keyPath !== null && store.keyPath !== undefined) options.keyPath = store.keyPath;
          if (store.autoIncrement) options.autoIncrement = true;
          const objectStore = db.createObjectStore(store.name, options);
          for (const index of store.indexes || []) {
            objectStore.createIndex(index.name, index.keyPath, { unique: !!index.unique, multiEntry: !!index.multiEntry });
          }
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Couldn't create the new library."));
      request.onblocked = () => reject(new Error("The new library is still open. Restart Margin and try again."));
    });
    connections.set(message.newName, database);
  }

  async function writeRecords(message) {
    const database = connections.get(message.newName);
    if (!database) throw new Error("The new library is not ready.");
    const transaction = database.transaction(message.store, "readwrite");
    const store = transaction.objectStore(message.store);
    for (const row of message.rows) {
      if (message.inline) store.put(row.value);
      else store.put(row.value, row.key);
    }
    await transactionDone(transaction);
    setStatus(message.progress || `Moving ${message.store}…`);
  }

  function copyLocalStorage(entries) {
    localStorage.clear();
    for (const [oldKey, value] of entries || []) {
      if (typeof oldKey !== "string" || typeof value !== "string") continue;
      const key = oldKey.startsWith(LEGACY_PREFIX) ? NEW_PREFIX + oldKey.slice(LEGACY_PREFIX.length) : oldKey;
      localStorage.setItem(key, value);
    }
  }

  async function handle(message) {
    switch (message.type) {
      case "legacy-ready":
        setStatus("Copying your library into Margin…");
        post({ type: "start" });
        return;
      case "schema":
        await createDatabase(message);
        setStatus(`Moving ${message.label || message.newName}…`);
        post({ type: "ack" });
        return;
      case "records":
        await writeRecords(message);
        post({ type: "ack" });
        return;
      case "local-storage":
        copyLocalStorage(message.entries);
        setStatus("Saving your preferences…");
        post({ type: "ack" });
        return;
      case "done":
        setStatus("Finishing up…");
        await window.marginDesktop?.completeMigration?.();
        finished = true;
        try { legacyWindow?.close(); } catch {}
        location.replace("/index.html");
        return;
      case "error":
        throw new Error(message.message || "The old library could not be read.");
    }
  }

  window.addEventListener("message", (event) => {
    if (!legacyWindow || event.source !== legacyWindow) return;
    if (event.origin !== LEGACY_ORIGIN && event.origin !== "null") return;
    chain = chain.then(() => handle(event.data || {})).catch(fail);
  });

  if (!legacyWindow) fail(new Error("The old library window could not be opened."));
  else setStatus("Preparing your existing library…");
})();
