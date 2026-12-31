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

const renderOrganizer = async (props: Partial<Parameters<typeof CourseOrganizer>[0]> = {}) => {
  const onRemoveDocument = props.onRemoveDocument ?? vi.fn();
  await act(async () => {
    root.render(createElement(CourseOrganizer, {
      course, onOpenDocument: () => {}, onUpdate: () => {}, ...props, onRemoveDocument,
    }));
  });
  return onRemoveDocument;
};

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

  it("highlights the document that is open in the reader", async () => {
    await renderOrganizer({ currentDocumentId: "doc-1" });
    const file = container.querySelector(".library-tree-file.current");
    expect(file).toBeTruthy();
    expect(file?.querySelector(".library-document-row.current")?.getAttribute("aria-current")).toBe("true");
  });

  it("asks before removing a file and only removes after confirming", async () => {
    const onRemoveDocument = vi.fn();
    await renderOrganizer({ onRemoveDocument });
    const remove = container.querySelector('[aria-label="Remove Notes.pdf"]') as HTMLButtonElement;
    await act(async () => { remove.click(); });
    expect(onRemoveDocument).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Notes.pdf");
    expect(dialog?.closest(".library-organizer")).toBeNull();
    expect([...dialog!.querySelectorAll("button")].map(button => button.textContent)).toEqual(["Cancel", "Remove"]);
    const cancel = [...dialog!.querySelectorAll("button")].find(button => button.textContent === "Cancel") as HTMLButtonElement;
    await act(async () => { cancel.click(); });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onRemoveDocument).not.toHaveBeenCalled();

    await act(async () => { remove.click(); });
    const confirm = [...document.querySelectorAll('[role="alertdialog"] button')].find(button => button.textContent === "Remove") as HTMLButtonElement;
    await act(async () => { confirm.click(); });
    expect(onRemoveDocument).toHaveBeenCalledWith("doc-1");
  });

  it("does not render a tree file whose document is gone", async () => {
    const orphan: StudyCourse = {
      ...course,
      folder: {
        name: "HCI",
        tree: [{
          kind: "folder", id: "folder-1", name: "Group Work", path: "Group Work", children: [
            { kind: "file", id: "file-1", documentId: "doc-1", name: "Notes.pdf", path: "Group Work/Notes.pdf" },
            { kind: "file", id: "file-2", documentId: "doc-missing", name: "Ghost.pdf", path: "Group Work/Ghost.pdf" },
          ],
        }],
      },
    };
    await act(async () => {
      root.render(createElement(CourseOrganizer, { course: orphan, onOpenDocument: () => {}, onRemoveDocument: () => {}, onUpdate: () => {} }));
    });
    expect(container.querySelector(".library-tree-file")).toBeTruthy();
    expect(container.textContent).not.toContain("Ghost.pdf");
  });
});
