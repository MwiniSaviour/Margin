import { describe, expect, it } from "vitest";
import { buildFolderTree, droppedFolderSelection, folderFiles, type FolderFile } from "./folderImport";

const item = (name: string, path: string): FolderFile => ({
  name,
  path,
  file: { name, size: 1 } as File,
  notes: [{ page: 1, text: "Speaker note" }],
  converted: true,
});

const fileEntry = (name: string, fullPath: string, file: File) => ({
  isFile: true, isDirectory: false, name, fullPath,
  file: (ok: (value: File) => void) => ok(file),
});
const folderEntry = (name: string, fullPath: string, children: unknown[]) => ({
  isFile: false, isDirectory: true, name, fullPath,
  createReader: () => {
    let sent = false;
    return {
      readEntries: (ok: (entries: unknown[]) => void) => {
        if (sent) ok([]);
        else { sent = true; ok(children); }
      },
    };
  },
});
const drop = (...entries: unknown[]) => ({
  items: entries.map(entry => ({ kind: "file", webkitGetAsEntry: () => entry })),
}) as unknown as DataTransfer;

describe("folder tree", () => {
  it("keeps converted presentation names and notes through the tree", () => {
    const tree = buildFolderTree([item("slides.pdf", "course/week/slides.pptx")]);
    const course = tree[0];
    expect(course.kind).toBe("folder");
    if (course.kind !== "folder") return;
    const week = course.children[0];
    expect(week.kind).toBe("folder");
    if (week.kind !== "folder") return;
    expect(week.children[0]).toMatchObject({
      kind: "file",
      name: "slides.pdf",
      path: "course/week/slides.pptx",
      notes: [{ page: 1, text: "Speaker note" }],
      converted: true,
    });
    expect(folderFiles(tree)).toMatchObject([{
      name: "slides.pdf",
      path: "course/week/slides.pptx",
      notes: [{ page: 1, text: "Speaker note" }],
      converted: true,
    }]);
  });

  it("builds a course folder selection from a dropped directory and keeps supported files", async () => {
    const notes = new File(["notes"], "notes.pdf", { type: "application/pdf" });
    const slides = new File(["slides"], "slides.pptx");
    const image = new File(["image"], "diagram.png", { type: "image/png" });
    const week = folderEntry("Week 1", "/Digital Logic/Week 1", [
      fileEntry("notes.pdf", "/Digital Logic/Week 1/notes.pdf", notes),
      fileEntry("diagram.png", "/Digital Logic/Week 1/diagram.png", image),
    ]);
    const root = folderEntry("Digital Logic", "/Digital Logic", [
      week,
      fileEntry("slides.pptx", "/Digital Logic/slides.pptx", slides),
    ]);

    const selection = await droppedFolderSelection(drop(root));

    expect(selection?.name).toBe("Digital Logic");
    expect(selection?.tree).toMatchObject([{
      kind: "folder", name: "Digital Logic", children: [
        { kind: "folder", name: "Week 1", children: [{ kind: "file", name: "notes.pdf", path: "Digital Logic/Week 1/notes.pdf" }] },
        { kind: "file", name: "slides.pptx", path: "Digital Logic/slides.pptx" },
      ],
    }]);
    expect(folderFiles(selection!.tree).map(file => file.name)).toEqual(["notes.pdf", "slides.pptx"]);
  });

  it("leaves a plain file drop to the normal course import", async () => {
    const notes = new File(["notes"], "notes.pdf", { type: "application/pdf" });
    expect(await droppedFolderSelection(drop(fileEntry("notes.pdf", "/notes.pdf", notes)))).toBeNull();
  });
});
