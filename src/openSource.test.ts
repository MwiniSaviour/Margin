import { describe, expect, it } from "vitest";
import { sourceForFile } from "./openSource";

const file = (name: string, type = "") => ({ name, type }) as File;

describe("sourceForFile", () => {
  it("uses the native Office converter for desktop presentations", () => {
    const input = file("slides.pptx");
    expect(sourceForFile(input, true, "course-1")).toEqual({
      kind: "word", name: "slides.pptx", file: input, courseId: "course-1",
    });
    expect(sourceForFile(file("slides.ppt"), true).kind).toBe("word");
  });

  it("keeps the JS fallback for browser and mobile presentations", () => {
    expect(sourceForFile(file("slides.pptx"), false)).toMatchObject({
      kind: "presentation", name: "slides.pptx",
    });
    expect(sourceForFile(file("slides.ppt"), false)).toMatchObject({ kind: "error" });
  });

  it("keeps existing Word and PDF routing", () => {
    expect(sourceForFile(file("notes.docx"), false).kind).toBe("word");
    expect(sourceForFile(file("notes.doc"), true).kind).toBe("word");
    expect(sourceForFile(file("notes.doc"), false)).toMatchObject({ kind: "error" });
    expect(sourceForFile(file("paper.pdf"), true)).toMatchObject({ kind: "blob", name: "paper.pdf" });
    expect(sourceForFile(file("bad.txt", "text/plain"), true)).toMatchObject({ kind: "error" });
  });
});
