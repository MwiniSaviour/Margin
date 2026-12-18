// Recently opened files, kept locally in IndexedDB so they can be reopened with one click.

import type { VisualNote } from "./visualNotes";
import type { StudyInteraction } from "./studyInteractionSchema";
import type { SavedDiscussion } from "./discussionNotes";
import { sha256Hex } from "./sha256";

export interface RecentFile {
  id: string;
  name: string;
  size: number;
  pages: number;
  openedAt: number;
  lastPage: number;
  thumb: string;
  data: Blob;
}

const DB_NAME = "studyguide";
const STORE = "recent";
const LEGACY = "recentByName";
const NOTES = "notes";
const AI = "ai";
const VISION = "vision";
const STUDY = "study";
const SOUNDS = "sounds";
export const COURSE_FILES = "courseFiles";
export const OCR = "ocr";
const MAX_RECENT = 8;
/** Bigger files aren't kept in Recent: each entry stores the whole PDF, so a few 300 MB downloads would be gigabytes of copies on disk. */
export const MAX_RECENT_FILE_BYTES = 50 * 1024 * 1024;
let connection: Promise<IDBDatabase> | null = null;

export function openStudyGuideDatabase(): Promise<IDBDatabase> {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 11);
    req.onupgradeneeded = event => {
      const database = req.result;
      // Older cards can pair one file's preview and position with another file's bytes.
      if (event.oldVersion < 4) {
        if (database.objectStoreNames.contains(STORE)) req.transaction!.objectStore(STORE).name = LEGACY;
        database.createObjectStore(STORE, { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains(NOTES)) database.createObjectStore(NOTES, { keyPath: "id" });
      if (!database.objectStoreNames.contains(AI)) database.createObjectStore(AI, { keyPath: "id" });
      if (!database.objectStoreNames.contains(VISION)) database.createObjectStore(VISION, { keyPath: "id" });
      if (!database.objectStoreNames.contains(OCR)) database.createObjectStore(OCR, { keyPath: "id" });
      if (!database.objectStoreNames.contains("versions")) database.createObjectStore("versions", { keyPath: "id" }).createIndex("byFamily", ["family", "number"], { unique: true });
      if (!database.objectStoreNames.contains("versionPdfs")) database.createObjectStore("versionPdfs");
      if (!database.objectStoreNames.contains("clearGenerations")) database.createObjectStore("clearGenerations");
      if (!database.objectStoreNames.contains(STUDY)) database.createObjectStore(STUDY, { keyPath: "id" });
      if (!database.objectStoreNames.contains(SOUNDS)) database.createObjectStore(SOUNDS, { keyPath: "id" });
      if (!database.objectStoreNames.contains(COURSE_FILES)) database.createObjectStore(COURSE_FILES, { keyPath: "id" });
    };
    req.onsuccess = () => {
      const database = req.result;
      database.onversionchange = () => { database.close(); connection = null; };
      database.onclose = () => { connection = null; };
      // A migration that runs out of quota can retry next time. Notes and chat still work.
      migrateRecentDatabase(database).catch(() => {}).then(() => resolve(database));
    };
    req.onerror = () => { connection = null; reject(req.error); };
  });
  return connection;
}

export async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, store = STORE): Promise<T> {
  const db = await openStudyGuideDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const req = fn(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(req.result);
    transaction.onabort = () => reject(transaction.error);
    req.onerror = () => reject(req.error);
  });
}

export async function contentKey(data: Uint8Array) {
  // Up to 2 MiB the old key already hashed every byte. Larger sampled keys cannot prove
  // which file owns old notes or chat, even if a file with the same sample is still in Recent.
  const prefix = data.byteLength <= 2 * 1024 * 1024 ? "sha256:" : "sha256-full:";
  const digest = typeof crypto !== "undefined" && crypto.subtle
    ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>)), (b) => b.toString(16).padStart(2, "0")).join("")
    : sha256Hex(data);
  return prefix + digest + ":" + data.byteLength;
}

export async function migrateRecentDatabase(database: IDBDatabase) {
  if (!database.objectStoreNames.contains(LEGACY)) return;
  const old = await new Promise<RecentFile[]>((resolve, reject) => {
    const request = database.transaction(LEGACY).objectStore(LEGACY).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  for (const file of old.sort((a, b) => b.openedAt - a.openedAt)) {
    let newId: string | undefined;
    if (file.data instanceof Blob && file.data.size <= MAX_RECENT_FILE_BYTES) {
      try { newId = await contentKey(new Uint8Array(await file.data.arrayBuffer())); } catch { continue; }
    }
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction([LEGACY, STORE, COURSE_FILES], "readwrite");
      const legacy = transaction.objectStore(LEGACY);
      const current = transaction.objectStore(STORE);
      const courseFiles = transaction.objectStore(COURSE_FILES);
      const writeIfMissing = (store: IDBObjectStore, id: string, value: unknown) => {
        const existing = store.getKey(id);
        existing.onsuccess = () => { if (existing.result === undefined) store.put(value); };
      };
      const source = legacy.getKey(file.id);
      source.onsuccess = () => {
        if (source.result === undefined) return;
        const row = { ...file, size: file.data.size };
        // Old courses still reference the legacy id. Keep it resolvable in both stores, and
        // copy the bytes into course storage before the legacy card is removed.
        writeIfMissing(courseFiles, file.id, {
          id: file.id, name: file.name, size: file.data.size, pages: file.pages,
          addedAt: file.openedAt, data: file.data,
        });
        if (newId) {
          writeIfMissing(current, newId, { ...row, id: newId });
          writeIfMissing(current, file.id, row);
          writeIfMissing(courseFiles, newId, {
            id: newId, name: file.name, size: file.data.size, pages: file.pages,
            addedAt: file.openedAt, data: file.data,
          });
        }
        legacy.delete(file.id);
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  }
}

export async function listRecent(): Promise<RecentFile[]> {
  try {
    const all = await tx<RecentFile[]>("readonly", (s) => s.getAll());
    return all.sort((a, b) => b.openedAt - a.openedAt);
  } catch {
    return [];
  }
}

export async function getRecent(id: string): Promise<RecentFile | undefined> {
  try {
    return await tx<RecentFile | undefined>("readonly", (s) => s.get(id));
  } catch {
    return undefined;
  }
}

/** Older course documents can still reference rows in the pre-content-key Recent store. */
export async function getLegacyRecent(id: string): Promise<RecentFile | undefined> {
  try {
    return await tx<RecentFile | undefined>("readonly", (s) => s.get(id), LEGACY);
  } catch {
    return undefined;
  }
}

export async function saveRecent(file: RecentFile) {
  try {
    await tx("readwrite", (store) => {
      store.put(file);
      const all: IDBRequest<RecentFile[]> = store.getAll();
      all.onsuccess = () => {
        for (const old of all.result.sort((a, b) => b.openedAt - a.openedAt).slice(MAX_RECENT)) store.delete(old.id);
      };
      return all;
    });
  } catch {
    /* storage may be unavailable (private mode); recent files are best-effort */
  }
}

export async function updateLastPage(id: string, lastPage: number) {
  try {
    const database = await openStudyGuideDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const request = store.get(id);
      request.onsuccess = () => {
        const file = request.result as RecentFile | undefined;
        if (file && file.lastPage !== lastPage) store.put({ ...file, lastPage });
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {}
}

// Active readers must not write old OCR back after the user removes it in another tab.
export function ocrEpoch(id: string) {
  try { return `${localStorage.getItem("studyguide:ocr:all") ?? ""}|${localStorage.getItem(`studyguide:ocr:${id}`) ?? ""}`; }
  catch { return null; }
}
function invalidateOcr(id?: string) {
  // When storage cannot be read, OCR writes are already disabled. If it can be read but not changed, fail
  // rather than allowing an open reader to restore data after deletion.
  if (ocrEpoch(id ?? "") === null) return;
  localStorage.setItem(id ? `studyguide:ocr:${id}` : "studyguide:ocr:all", `${Date.now()}-${Math.random()}`);
}

/** Removes saved OCR without deleting recent documents, annotations, or conversations. */
export async function clearRecognizedText() {
  invalidateOcr();
  await tx("readwrite", s => s.clear(), OCR);
}

export async function clearRecent() {
  invalidateOcr();
  try {
    const db = await openStudyGuideDatabase();
    const stores = db.objectStoreNames.contains(LEGACY) ? [STORE, LEGACY, OCR] : [STORE, OCR];
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(stores, "readwrite");
      for (const name of stores) transaction.objectStore(name).clear();
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } catch (error) {
    throw error;
  }
}

export async function removeRecent(id: string) {
  invalidateOcr(id);
  try {
    const db = await openStudyGuideDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([STORE, OCR], "readwrite");
      transaction.objectStore(STORE).delete(id);
      transaction.objectStore(OCR).delete(IDBKeyRange.bound(`${id}#`, `${id}#\uffff`));
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } catch (error) {
    throw error;
  }
}

// ── Highlights and notes ──────────────────────────────────────────────
// Saved per document (same id as Recent) so markup survives closing studyGuide.

export interface StoredMark {
  id: string;
  type: "highlight" | "ink" | "freetext";
  shape?: import("./shapes").Shape;
  page: number; // 0-based
  text: string;
  note: string;
  noteHtml?: string;
  color: string;
  createdAt: number;
  /** pdf.js editor serialization, used to recreate the mark. */
  data: Record<string, unknown>;
}

export interface DocNotes {
  id: string;
  note: string;
  noteHtml?: string;
  marks: StoredMark[];
  bookmarkedPages?: number[]; // One-based, absent in older records.
  /** Saved passage/image chats, keyed by discussion id. */
  discussions?: Record<string, SavedDiscussion>;
  standaloneNotes?: import("./markup").StandaloneNote[];
  noteImages?: Record<string, string[]>;
  updatedAt: number;
}

export type StoredCategory = typeof NOTES | typeof AI | typeof VISION | typeof STUDY;
const CLEAR_CHANNEL = "studyguide:stored-data-cleared";

export function onStoredDataCleared(listener: (category: StoredCategory, generation: number) => void) {
  const channel = new BroadcastChannel(CLEAR_CHANNEL);
  channel.onmessage = ({ data }) => listener(data.category, data.generation);
  return () => channel.close();
}

export async function countStoredData() {
  const [notes, ai, vision, study] = await Promise.all([NOTES, AI, VISION, STUDY].map(store => tx("readonly", s => s.count(), store)));
  return { notes, ai, vision, study };
}

// Read the generation in the same transaction as the record. A suspended tab or an old autosave
// can then never write a cleared annotation or conversation back, even before its notification arrives.
async function withGeneration<T>(category: StoredCategory, mode: IDBTransactionMode,
  run: (store: IDBObjectStore, generation: number, generations: IDBObjectStore) => IDBRequest<T> | void) {
  const db = await openStudyGuideDatabase();
  return new Promise<{ value: T | undefined; generation: number }>((resolve, reject) => {
    const transaction = db.transaction([category, "clearGenerations"], mode);
    const generations = transaction.objectStore("clearGenerations");
    const read = generations.get(category);
    let result: IDBRequest<T> | void;
    read.onsuccess = () => { result = run(transaction.objectStore(category), read.result ?? 0, generations); };
    transaction.oncomplete = () => resolve({ value: result?.result, generation: read.result ?? 0 });
    transaction.onabort = () => reject(transaction.error ?? new Error("Stored data is unavailable."));
  });
}

export async function clearStoredData(category: StoredCategory) {
  const { generation } = await withGeneration(category, "readwrite", (store, current, generations) => {
    generations.put(current + 1, category);
    return store.clear();
  });
  const channel = new BroadcastChannel(CLEAR_CHANNEL);
  channel.postMessage({ category, generation: generation + 1 });
  channel.close();
  if (category === STUDY) {
    await tx("readwrite", store => store.clear(), COURSE_FILES);
    const studyChannel = new BroadcastChannel("studyguide:study-changed");
    studyChannel.postMessage({ cleared: true });
    studyChannel.close();
  }
}

export function getStudyRecord<T>(id: string) {
  return tx<T | undefined>("readonly", store => store.get(id), STUDY);
}

export async function updateStudyRecord<T extends { id: string }>(id: string, update: (current: T | undefined) => T) {
  const db = await openStudyGuideDatabase();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(STUDY, "readwrite");
    const store = transaction.objectStore(STUDY);
    const request = store.get(id) as IDBRequest<T | undefined>;
    let updated: T | undefined;
    request.onsuccess = () => {
      try {
        updated = update(request.result);
        store.put(updated);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => updated
      ? resolve(updated)
      : reject(new Error("Study data was not updated."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Study data could not be saved."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Study data could not be saved."));
  });
}

async function readStored<T>(category: StoredCategory, id: string) {
  try { return await withGeneration<T | undefined>(category, "readonly", store => store.get(id)); }
  catch { return { value: undefined, generation: 0 }; }
}

async function saveStored(category: StoredCategory, id: string, value: unknown, generation: number) {
  try {
    await withGeneration(category, "readwrite", (store, current) => {
      if (generation !== current) return;
      if (value) store.put(value);
      else store.delete(id);
    });
  } catch { /* Autosaves are best effort when storage is unavailable. */ }
}

export function getNotes(id: string) {
  return readStored<DocNotes>(NOTES, id);
}

export function saveNotes(notes: DocNotes, generation: number) {
  const OWN_FIELDS = new Set(["id", "note", "noteHtml", "marks", "bookmarkedPages", "discussions", "standaloneNotes", "noteImages", "updatedAt"]);
  // Unknown fields from older records (quiz or document data) are part of the note too.
  const extra = Object.keys(notes).some(key => !OWN_FIELDS.has(key));
  const keep = notes.note.trim() || notes.marks.length || notes.bookmarkedPages?.length
    || Object.keys(notes.discussions ?? {}).length || notes.standaloneNotes?.length
    || Object.keys(notes.noteImages ?? {}).length || extra;
  return saveStored(NOTES, notes.id, keep ? notes : undefined, generation);
}

// ── Ask AI conversations ──────────────────────────────────────────────
// One conversation per document (same content-based id as notes), so it's there when the document is reopened.

export interface StoredAiMessage {
  role: "user" | "assistant";
  content: string;
  context?: { text: string; page: number };
  interaction?: StudyInteraction;
}

export async function getAiHistory(id: string) {
  const { value, generation } = await readStored<{ messages: StoredAiMessage[] }>(AI, id);
  return { messages: Array.isArray(value?.messages) ? value.messages : [], generation };
}

export function saveAiHistory(id: string, messages: StoredAiMessage[], generation: number) {
  return saveStored(AI, id, messages.length ? { id, messages, updatedAt: Date.now() } : undefined, generation);
}

/** Deletes one document's saved chat without relying on generation guards. */
export function deleteAiHistory(id: string) {
  return tx("readwrite", store => store.delete(id), AI);
}

export interface AiConversationSummary { id: string; updatedAt: number; preview: string }

export async function listAiConversations(): Promise<AiConversationSummary[]> {
  const db = await openStudyGuideDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(AI, "readonly");
    const request = transaction.objectStore(AI).openCursor();
    const rows: AiConversationSummary[] = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const value = cursor.value as { messages?: StoredAiMessage[]; updatedAt?: number } | undefined;
      const messages = Array.isArray(value?.messages) ? value.messages : [];
      rows.push({ id: String(cursor.key), updatedAt: Number(value?.updatedAt) || 0,
        preview: String(messages[0]?.content ?? "").slice(0, 80) });
      cursor.continue();
    };
    transaction.oncomplete = () => resolve(rows.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30));
    transaction.onerror = () => reject(transaction.error);
  });
}

// ── Per-page visual notes ──────────────────────────────────────────────

export interface StoredVisualNotes { notes: VisualNote[] }

export async function getVisualNotes(id: string) {
  const { value, generation } = await readStored<StoredVisualNotes>(VISION, id);
  return { notes: Array.isArray(value?.notes) ? value.notes : [], generation };
}

export function saveVisualNotes(id: string, notes: StoredVisualNotes["notes"], generation: number) {
  return saveStored(VISION, id, notes.length ? { id, notes, updatedAt: Date.now() } : undefined, generation);
}
