import { DOCUMENT_INDEX_VERSION, type DocumentIndex } from "./documentIndex";

const DB_NAME = "margin-doc-index";
const DB_VERSION = 1;
const STORE = "docIndex";
const GENERATIONS = "generations";

let connection: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable."));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE, { keyPath: "docId" });
      if (!database.objectStoreNames.contains(GENERATIONS)) database.createObjectStore(GENERATIONS);
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        connection = null;
      };
      database.onclose = () => {
        connection = null;
      };
      resolve(database);
    };
    request.onerror = () => {
      connection = null;
      reject(request.error ?? new Error("The document index database could not be opened."));
    };
    request.onblocked = () => {
      connection = null;
      reject(new Error("The document index database is blocked by another connection."));
    };
  });
  return connection;
}

function generationValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export async function getDocumentIndex(docId: string): Promise<{ index?: DocumentIndex; generation: number }> {
  try {
    const database = await openDatabase();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction([STORE, GENERATIONS], "readonly");
      const generations = transaction.objectStore(GENERATIONS);
      const request = transaction.objectStore(STORE).get(docId);
      const generationRequest = generations.get(docId);
      transaction.oncomplete = () => {
        const stored = request.result as DocumentIndex | undefined;
        const index = stored && stored.docId === docId && stored.version === DOCUMENT_INDEX_VERSION ? stored : undefined;
        resolve({ index, generation: generationValue(generationRequest.result) });
      };
      transaction.onerror = () => reject(transaction.error ?? new Error("The document index could not be read."));
      transaction.onabort = () => reject(transaction.error ?? new Error("The document index could not be read."));
    });
  } catch {
    return { generation: 0 };
  }
}

export async function saveDocumentIndex(docId: string, index: DocumentIndex, generation?: number): Promise<boolean> {
  try {
    const database = await openDatabase();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction([STORE, GENERATIONS], "readwrite");
      const generations = transaction.objectStore(GENERATIONS);
      const store = transaction.objectStore(STORE);
      const read = generations.get(docId);
      let written = false;
      read.onsuccess = () => {
        const current = generationValue(read.result);
        if (generation !== undefined && generation !== current) return;
        store.put({ ...index, docId });
        written = true;
      };
      transaction.oncomplete = () => resolve(written);
      transaction.onerror = () => reject(transaction.error ?? new Error("The document index could not be saved."));
      transaction.onabort = () => reject(transaction.error ?? new Error("The document index could not be saved."));
    });
  } catch {
    return false;
  }
}

export async function clearDocumentIndex(docId: string): Promise<number> {
  try {
    const database = await openDatabase();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction([STORE, GENERATIONS], "readwrite");
      const generations = transaction.objectStore(GENERATIONS);
      const store = transaction.objectStore(STORE);
      const read = generations.get(docId);
      let next = 0;
      read.onsuccess = () => {
        next = generationValue(read.result) + 1;
        generations.put(next, docId);
        store.delete(docId);
      };
      transaction.oncomplete = () => resolve(next);
      transaction.onerror = () => reject(transaction.error ?? new Error("The document index could not be cleared."));
      transaction.onabort = () => reject(transaction.error ?? new Error("The document index could not be cleared."));
    });
  } catch {
    return 0;
  }
}
