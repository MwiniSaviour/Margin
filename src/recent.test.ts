import { webcrypto } from "node:crypto";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { contentKey, migrateRecentDatabase } from "./recent";

afterEach(() => vi.unstubAllGlobals());

describe("contentKey with Web Crypto", () => {
  it("keeps the existing SHA-256 identifier", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const bytes = new TextEncoder().encode("abc");
    expect(await contentKey(bytes)).toBe(
      "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad:3"
    );
  });
});

describe("contentKey without Web Crypto", () => {
  it("uses the software SHA-256 fallback", async () => {
    vi.stubGlobal("crypto", { subtle: undefined });
    const bytes = new TextEncoder().encode("abc");
    expect(await contentKey(bytes)).toBe(
      "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad:3"
    );
  });
});

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function put(db: IDBDatabase, store: string, value: unknown) {
  const tx = db.transaction(store, "readwrite");
  await request(tx.objectStore(store).put(value));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function get<T>(db: IDBDatabase, store: string, key: string) {
  return request<T | undefined>(db.transaction(store).objectStore(store).get(key));
}

describe("legacy recent migration", () => {
  beforeAll(() => {
    Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
    vi.stubGlobal("crypto", webcrypto);
  });

  it("keeps old course document ids resolvable after migration", async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("recent-migration-test", 1);
      open.onupgradeneeded = () => {
        for (const name of ["recentByName", "recent", "courseFiles", "study"]) {
          open.result.createObjectStore(name, { keyPath: "id" });
        }
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const data = new Blob(["hello world"]);
    await put(db, "recentByName", {
      id: "old-id", name: "Lesson.pdf", size: data.size, pages: 1,
      openedAt: 10, lastPage: 1, thumb: "", data,
    });
    await put(db, "study", {
      id: "workspace",
      courses: [{ id: "course-1", name: "Course", documents: [{ id: "old-id", name: "Lesson.pdf" }], links: [] }],
    });
    const newId = await contentKey(new Uint8Array(await data.arrayBuffer()));

    await migrateRecentDatabase(db);

    expect(await get(db, "recent", "old-id")).toMatchObject({ id: "old-id" });
    expect(await get(db, "recent", newId)).toMatchObject({ id: newId });
    expect(await get(db, "courseFiles", "old-id")).toMatchObject({ id: "old-id" });
    expect(await get(db, "study", "workspace")).toMatchObject({
      courses: [{ documents: [{ id: "old-id" }] }],
    });
    db.close();
  });
});
