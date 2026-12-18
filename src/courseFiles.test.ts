import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeAll, describe, expect, it } from "vitest";
import { getCourseDocument } from "./courseFiles";

function put(db: IDBDatabase, store: string, value: unknown): Promise<void> {
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(value);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

describe("course documents", () => {
  beforeAll(() => {
    Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
  });

  it("falls back to legacy recent rows for older courses", async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("studyguide", 11);
      open.onupgradeneeded = () => {
        for (const name of ["recent", "recentByName", "notes", "ai", "vision", "ocr", "versions", "versionPdfs", "clearGenerations", "study", "sounds", "courseFiles"]) {
          if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name, { keyPath: "id" });
        }
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const data = new Blob(["legacy lesson"]);
    await put(db, "recentByName", {
      id: "legacy-id", name: "Lesson.pdf", size: data.size, pages: 1,
      openedAt: 10, lastPage: 1, thumb: "", data,
    });

    const file = await getCourseDocument("legacy-id");

    expect(file).toMatchObject({ id: "legacy-id", name: "Lesson.pdf" });
    expect(await file?.data.text()).toBe("legacy lesson");
    db.close();
  });
});
