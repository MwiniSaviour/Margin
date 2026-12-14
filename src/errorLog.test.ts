import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearReaderError, lastReaderError, recordReaderError } from "./errorLog";

function stubStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => data.clear(),
  };
  vi.stubGlobal("localStorage", storage);
  return storage;
}

describe("reader error log", () => {
  beforeEach(() => {
    stubStorage();
    clearReaderError();
  });

  it("persists the real error message and stack so a crash can be diagnosed", () => {
    const error = new Error("listener.remove is not a function");
    recordReaderError(error, "in AiPanel");
    const saved = lastReaderError();
    expect(saved?.message).toBe("listener.remove is not a function");
    expect(saved?.stack).toContain("listener.remove is not a function");
    expect(saved?.componentStack).toBe("in AiPanel");
    expect(localStorage.getItem("studyguide:last-reader-error")).toContain("listener.remove is not a function");
  });
});
