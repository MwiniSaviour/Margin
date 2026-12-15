import { describe, expect, it } from "vitest";
import { buildFolderTree, folderFiles, type FolderFile } from "./folderImport";

const item = (name: string, path: string): FolderFile => ({
  name,
  path,
  file: { name, size: 1 } as File,
  notes: [{ page: 1, text: "Speaker note" }],
  converted: true,
});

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
});
