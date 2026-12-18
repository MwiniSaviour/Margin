import { COURSE_FILES, getLegacyRecent, getRecent, MAX_RECENT_FILE_BYTES, tx } from "./recent";

export interface CourseFile {
  id: string;
  name: string;
  size: number;
  pages: number;
  addedAt: number;
  data: Blob;
}

export async function saveCourseFile(file: CourseFile) {
  if (file.size > MAX_RECENT_FILE_BYTES) return false;
  try { await tx("readwrite", store => store.put(file), COURSE_FILES); return true; }
  catch { return false; }
}

/** Copies a document that came from Recent into durable course storage. */
export async function saveCourseDocument(id: string) {
  const file = await getRecent(id);
  if (!file) return false;
  return saveCourseFile({ id, name: file.name, size: file.size, pages: file.pages, addedAt: Date.now(), data: file.data });
}

export function getCourseFile(id: string) {
  return tx<CourseFile | undefined>("readonly", store => store.get(id), COURSE_FILES);
}

/** Course files first; Recent and the pre-content-key store remain fallbacks for older documents. */
export async function getCourseDocument(id: string): Promise<CourseFile | undefined> {
  const saved = await getCourseFile(id).catch(() => undefined);
  if (saved) return saved;
  const recent = await getRecent(id) ?? await getLegacyRecent(id);
  return recent ? { id: recent.id, name: recent.name, size: recent.size, pages: recent.pages, addedAt: recent.openedAt, data: recent.data } : undefined;
}
