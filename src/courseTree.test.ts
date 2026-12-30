import { describe, expect, it } from "vitest";
import type { CourseTreeNode } from "./study";
import { addFolder, deleteFolder, fileDocumentIds, folderPaths, moveFile, removeDocument, renameFolder } from "./courseTree";

const tree: CourseTreeNode[] = [
  { kind: "file", id: "f1", name: "notes.pdf", path: "notes.pdf", documentId: "doc1" },
];

describe("course tree", () => {
  it("creates nested folders and renames them with their paths", () => {
    const withModule = addFolder(tree, null, "Lectures");
    const module = withModule.find(node => node.kind === "folder");
    expect(module?.name).toBe("Lectures");
    const withSub = addFolder(withModule, module!.id, "Week 1");
    expect(folderPaths(withSub).map(folder => folder.path)).toEqual(["Lectures", "Lectures/Week 1"]);
    const renamed = renameFolder(withSub, module!.id, "Readings");
    expect(folderPaths(renamed).map(folder => folder.path)).toEqual(["Readings", "Readings/Week 1"]);
  });

  it("moves a file into a folder and back to the root", () => {
    const withFolder = addFolder(tree, null, "Revision");
    const folder = withFolder.find(node => node.kind === "folder")!;
    const moved = moveFile(withFolder, "doc1", folder.id);
    expect(fileDocumentIds(moved).has("doc1")).toBe(true);
    expect(moved.find(node => node.kind === "folder")?.children).toHaveLength(1);
    const rooted = moveFile(moved, "doc1", null);
    expect(rooted.some(node => node.kind === "file" && node.documentId === "doc1")).toBe(true);
  });

  it("deletes a folder but keeps its files in the course", () => {
    const withFolder = addFolder(tree, null, "Research");
    const folder = withFolder.find(node => node.kind === "folder")!;
    const moved = moveFile(withFolder, "doc1", folder.id);
    expect(fileDocumentIds(deleteFolder(moved, folder.id)).has("doc1")).toBe(true);
  });

  it("removes a document from nested folders without touching other files", () => {
    const withFolder = addFolder(tree, null, "Research");
    const folder = withFolder.find(node => node.kind === "folder")!;
    const moved = moveFile(withFolder, "doc1", folder.id);
    const both: CourseTreeNode[] = [...moved, { kind: "file", id: "f2", name: "slides.pdf", path: "slides.pdf", documentId: "doc2" }];
    const removed = removeDocument(both, "doc1");
    expect(fileDocumentIds(removed).has("doc1")).toBe(false);
    expect(fileDocumentIds(removed).has("doc2")).toBe(true);
    expect(removed.some(node => node.kind === "folder")).toBe(true);
  });
});
