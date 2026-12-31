// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StudyLibrary } from "./StudyLibrary";
import type { StudyCourse, StudyDocument } from "./study";
import { getStudyWorkspace, updateStudyWorkspace } from "./study";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeBroadcastChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage() {}
  close() {}
}

beforeAll(() => {
  Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange, BroadcastChannel: FakeBroadcastChannel });
});

let root: Root;
let container: HTMLElement;
let libraryId = 0;

const hciCourse = (): StudyCourse => ({
  id: "course-hci",
  name: "Human Computer Interaction 1",
  documents: [{ id: "doc-1", name: "Notes.pdf" }],
  links: [],
  folder: {
    name: "Human Computer Interaction 1",
    tree: [{
      kind: "folder", id: "folder-1", name: "Group Work", path: "Group Work", children: [
        { kind: "file", id: "file-1", documentId: "doc-1", name: "Notes.pdf", path: "Group Work/Notes.pdf" },
      ],
    }],
  },
});

const biologyCourse = (): StudyCourse => ({
  id: "course-bio",
  name: "Biology",
  documents: [{ id: "doc-2", name: "Cells.pdf" }],
  links: [],
});

const waitFor = async (assertion: () => void) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      if (attempt >= 100) throw error;
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
  }
};

beforeEach(async () => {
  localStorage.clear();
  await updateStudyWorkspace(() => ({ id: "workspace", courses: [] }));
  libraryId += 1;
  container = document.createElement("div");
  container.id = `study-library-${libraryId}`;
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const mountLibrary = async (currentDocument: StudyDocument) => {
  const onCourseChange = vi.fn();
  await act(async () => {
    root.render(createElement(StudyLibrary, {
      currentDocument,
      canSaveCurrent: true,
      onOpenDocument: vi.fn(),
      onOpenLink: vi.fn(),
      onCourseChange,
      onPickFolder: vi.fn(async () => null),
      onImportFolder: vi.fn(async () => ({ imported: 0, skipped: 0 })),
      onImportFiles: vi.fn(),
    }));
  });
  await waitFor(() => expect(container.querySelector(".study-course")).toBeTruthy());
  return onCourseChange;
};

describe("study library courses", () => {
  it("marks the course and exact file being read", async () => {
    await updateStudyWorkspace(() => ({ id: "workspace", courses: [biologyCourse(), hciCourse()] }));
    const onCourseChange = await mountLibrary({ id: "doc-1", name: "Notes.pdf" });

    await waitFor(() => expect(container.querySelector(".study-course.active")).toBeTruthy());
    const active = container.querySelector(".study-course.active")!;
    expect(active.textContent).toContain("Human Computer Interaction 1");
    expect(active.querySelector(".study-course-title")?.getAttribute("aria-expanded")).toBe("true");
    expect(active.querySelector(".library-tree-file.current")?.textContent).toContain("Notes.pdf");

    const biology = [...container.querySelectorAll(".study-course")].find(section => section.textContent?.includes("Biology"))!;
    expect(biology.classList.contains("selected")).toBe(true);
    expect(biology.classList.contains("active")).toBe(false);
    expect(biology.querySelector(".library-tree-file.current")).toBeNull();
    expect(onCourseChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "course-hci" }));
  });

  it("highlights a selected course title without duplicating the active course panel on its items", async () => {
    await updateStudyWorkspace(() => ({ id: "workspace", courses: [biologyCourse(), hciCourse()] }));
    await mountLibrary({ id: "doc-1", name: "Notes.pdf" });
    await waitFor(() => expect(container.querySelector(".study-course.active")).toBeTruthy());

    const biology = [...container.querySelectorAll(".study-course")].find(section => section.textContent?.includes("Biology")) as HTMLElement;
    await act(async () => { (biology.querySelector(".study-course-title") as HTMLButtonElement).click(); });
    expect(biology.classList.contains("selected")).toBe(true);
    expect(biology.classList.contains("active")).toBe(false);
    expect(container.querySelector(".study-course.active")?.textContent).toContain("Human Computer Interaction 1");

    const css = readFileSync("src/reading-tools.css", "utf8");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
      selectors: match[1].split(",").map(selector => selector.trim()),
      body: match[2],
    }));
    expect(rules.some(rule => rule.selectors.includes(".study-course.selected") && /background\s*:/.test(rule.body))).toBe(false);
    expect(rules.some(rule => rule.selectors.includes(".study-course.active") && /background\s*:\s*var\(--accent-soft\)/.test(rule.body))).toBe(true);
    expect(rules.some(rule => rule.selectors.includes(".study-course.selected > .study-course-title")
      && /background\s*:\s*var\(--accent-soft\)/.test(rule.body))).toBe(true);
  });

  it("removes a file only after confirmation and prunes it from its folder tree", async () => {
    await updateStudyWorkspace(() => ({ id: "workspace", courses: [hciCourse()] }));
    await mountLibrary({ id: "doc-1", name: "Notes.pdf" });
    const row = container.querySelector('[aria-label="Remove Notes.pdf"]') as HTMLButtonElement;
    expect(row).toBeTruthy();

    await act(async () => { row.click(); });
    expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
    expect((await getStudyWorkspace()).courses[0].documents).toHaveLength(1);

    const cancel = [...document.querySelectorAll('[role="alertdialog"] button')].find(button => button.textContent === "Cancel") as HTMLButtonElement;
    await act(async () => { cancel.click(); });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect((await getStudyWorkspace()).courses[0].documents).toHaveLength(1);

    await act(async () => { row.click(); });
    const confirm = [...document.querySelectorAll('[role="alertdialog"] button')].find(button => button.textContent === "Remove") as HTMLButtonElement;
    await act(async () => { confirm.click(); });

    await waitFor(() => expect(container.querySelector('[aria-label="Remove Notes.pdf"]')).toBeNull());
    const saved = (await getStudyWorkspace()).courses[0];
    expect(saved.documents).toHaveLength(0);
    expect(JSON.stringify(saved.folder?.tree ?? [])).not.toContain("doc-1");
  });
});
