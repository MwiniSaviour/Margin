(function () {
  const LEGACY_ORIGIN = "app://studyguide";
  const PARENT_ORIGIN = "app://margin";
  const LEGACY_PREFIX = "studyguide";
  const NEW_PREFIX = "margin";
  const endpoint = window.opener;
  const BATCH_SIZE = 20;
  let pending = null;
  let started = false;

  function sendAndWait(message) {
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      endpoint.postMessage(message, "*");
    });
  }

  function mapDatabaseName(name) {
    return name.startsWith(LEGACY_PREFIX) ? NEW_PREFIX + name.slice(LEGACY_PREFIX.length) : name;
  }

  function openExisting(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Couldn't read the old library."));
      request.onblocked = () => reject(new Error("Close the old app and try again."));
    });
  }

  function schemaOf(database) {
    const stores = [];
    for (let i = 0; i < database.objectStoreNames.length; i++) {
      const name = database.objectStoreNames[i];
      const store = database.transaction(name, "readonly").objectStore(name);
      const indexes = [];
      for (let j = 0; j < store.indexNames.length; j++) {
        const indexName = store.indexNames[j];
        const index = store.index(indexName);
        indexes.push({ name: index.name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry });
      }
      stores.push({ name, keyPath: store.keyPath ?? null, autoIncrement: !!store.autoIncrement, indexes });
    }
    return stores;
  }

  function readRecords(database, storeName) {
    return new Promise((resolve, reject) => {
      const store = database.transaction(storeName, "readonly").objectStore(storeName);
      const rows = [];
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve(rows); return; }
        rows.push({ key: cursor.primaryKey, value: cursor.value });
        cursor.continue();
      };
      request.onerror = () => reject(request.error || new Error("Couldn't read the old library."));
    });
  }

  async function run() {
    const databases = typeof indexedDB.databases === "function"
      ? (await indexedDB.databases()).filter(db => db.name && db.name.startsWith(LEGACY_PREFIX))
      : [];
    for (const info of databases) {
      const database = await openExisting(info.name);
      const newName = mapDatabaseName(info.name);
      const stores = schemaOf(database);
      await sendAndWait({ type: "schema", newName, version: database.version, stores, label: info.name });
      for (const store of stores) {
        const rows = await readRecords(database, store.name);
        for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
          await sendAndWait({
            type: "records",
            newName,
            store: store.name,
            inline: store.keyPath !== null && store.keyPath !== undefined,
            rows: rows.slice(offset, offset + BATCH_SIZE),
            progress: `Moving ${store.name}…`,
          });
        }
      }
      database.close();
    }
    const entries = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== null) entries.push([key, localStorage.getItem(key) ?? ""]);
    }
    await sendAndWait({ type: "local-storage", entries });
    endpoint.postMessage({ type: "done" }, "*");
  }

  window.addEventListener("message", (event) => {
    if (!endpoint || event.source !== endpoint) return;
    if (event.origin !== PARENT_ORIGIN && event.origin !== "null") return;
    const data = event.data || {};
    if (data.type === "ack") {
      const waiter = pending;
      pending = null;
      waiter?.resolve();
      return;
    }
    if (data.type === "start" && !started) {
      started = true;
      run().catch((error) => {
        pending = null;
        endpoint.postMessage({ type: "error", message: error?.message || String(error) }, "*");
      });
    }
  });

  if (endpoint) endpoint.postMessage({ type: "legacy-ready" }, "*");
})();
