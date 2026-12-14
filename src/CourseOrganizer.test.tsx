// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourseOrganizer } from "./CourseOrganizer";
import type { StudyCourse } from "./study";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

const course: StudyCourse = {
  id: "course-1",
  name: "HCI",
  documents: [{ id: "doc-1", name: "Notes.pdf", path: "notes.pdf", size: 1 } as never],
  links: [],
  folder: {
    name: "HCI",
    tree: [{
      kind: "folder", id: "folder-1", name: "Group Work", path: "Group Work",
      children: [{ kind: "file", id: "file-1", documentId: "doc-1", name: "Notes.pdf", path: "Group Work/Notes.pdf" }],
    }],
  },
};

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("course organizer", () => {
  it("offers Add files on a folder instead of New subfolder", async () => {
    const onAddFiles = vi.fn();
    await act(async () => {
      root.render(createElement(CourseOrganizer, {
        course, onAddFiles,
        onOpenDocument: () => {}, onRemoveDocument: () => {}, onUpdate: () => {},
      }));
    });
    expect(container.querySelector('[aria-label="New subfolder in Group Work"]')).toBeNull();
    const button = container.querySelector('[aria-label="Add files in Group Work"]') as HTMLButtonElement;
    expect(button).toBeTruthy();
    await act(async () => { button.click(); });
    expect(onAddFiles).toHaveBeenCalledTimes(1);
  });
});
