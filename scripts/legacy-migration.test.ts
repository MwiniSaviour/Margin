import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const migration = require("../electron/legacy-migration/migration.cjs");

const dirs: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  delete process.env.MARGIN_TEST_LEGACY_USER_DATA;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("legacy profile migration", () => {
  it("copies user data and leaves the source and cache files alone", () => {
    const oldProfile = temp("margin-old-profile-");
    const newProfile = temp("margin-new-profile-");
    mkdirSync(path.join(oldProfile, "IndexedDB"), { recursive: true });
    mkdirSync(path.join(oldProfile, "Local Storage"), { recursive: true });
    mkdirSync(path.join(oldProfile, "offline-models"), { recursive: true });
    mkdirSync(path.join(oldProfile, "Cache"), { recursive: true });
    writeFileSync(path.join(oldProfile, "IndexedDB", "data"), "notes");
    writeFileSync(path.join(oldProfile, "offline-models", "model.gguf"), "weights");
    writeFileSync(path.join(oldProfile, "window-state.json"), "{\"maximized\":true}");
    writeFileSync(path.join(oldProfile, "Cache", "ignored"), "cache");

    migration.copyProfile(oldProfile, newProfile);

    expect(readFileSync(path.join(newProfile, "IndexedDB", "data"), "utf8")).toBe("notes");
    expect(readFileSync(path.join(newProfile, "offline-models", "model.gguf"), "utf8")).toBe("weights");
    expect(readFileSync(path.join(newProfile, "window-state.json"), "utf8")).toContain("maximized");
    expect(existsSync(path.join(newProfile, "Cache"))).toBe(false);
    expect(readFileSync(path.join(oldProfile, "IndexedDB", "data"), "utf8")).toBe("notes");
  });

  it("runs once, then marks the new profile complete", () => {
    const appData = temp("margin-app-data-");
    const oldProfile = path.join(appData, "studyGuide");
    const newProfile = path.join(appData, "Margin");
    mkdirSync(path.join(oldProfile, "ai"), { recursive: true });
    writeFileSync(path.join(oldProfile, "ai", "session.json"), "token");
    process.env.MARGIN_TEST_LEGACY_USER_DATA = oldProfile;
    const app = { isPackaged: false, getPath: (name: string) => name === "userData" ? newProfile : appData };

    expect(migration.prepare(app)).toMatchObject({ needed: true });
    expect(readFileSync(path.join(newProfile, "ai", "session.json"), "utf8")).toBe("token");
    expect(existsSync(path.join(newProfile, migration.MARKER))).toBe(false);

    migration.complete(newProfile);
    expect(existsSync(path.join(newProfile, migration.MARKER))).toBe(true);
    expect(migration.prepare(app)).toMatchObject({ needed: false });
  });

  it("does not treat a missing legacy profile as pending", () => {
    const appData = temp("margin-app-data-");
    const app = { isPackaged: false, getPath: (name: string) => name === "userData" ? path.join(appData, "Margin") : appData };
    expect(migration.prepare(app)).toMatchObject({ needed: false });
  });
});
