export interface ReaderErrorRecord {
  at: string;
  message: string;
  stack: string;
  componentStack: string;
  href: string;
  platform: string;
}

const KEY = "studyguide:last-reader-error";
let last: ReaderErrorRecord | null = null;

export function recordReaderError(error: unknown, componentStack = ""): ReaderErrorRecord {
  const record: ReaderErrorRecord = {
    at: new Date().toISOString(),
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack ?? "" : "",
    componentStack,
    href: typeof location === "undefined" ? "" : location.href,
    platform: typeof window === "undefined" ? "web" : window.studyGuideDesktop?.platform ?? "web",
  };
  last = record;
  try { localStorage.setItem(KEY, JSON.stringify(record)); } catch { /* Storage may be unavailable. */ }
  try { console.error("studyGuide reader failed", error, componentStack); } catch { /* Logging must never throw. */ }
  return record;
}

export function lastReaderError(): ReaderErrorRecord | null {
  if (last) return last;
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) as ReaderErrorRecord : null;
  } catch {
    return null;
  }
}

export function clearReaderError() {
  last = null;
  try { localStorage.removeItem(KEY); } catch { /* Storage may be unavailable. */ }
}
