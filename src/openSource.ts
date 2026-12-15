import type { OpenSource } from "./documentTabs";

/** Choose the first converter a picked file should use. Desktop Office files keep their disk path. */
export function sourceForFile(file: File, nativeOffice: boolean, courseId?: string): OpenSource {
  const name = file.name;
  if (nativeOffice && /\.(docx?|pptx?)$/i.test(name)) {
    return { kind: "word", name, file, courseId };
  }
  if (/\.docx$/i.test(name)) return { kind: "word", name, file, courseId };
  if (/\.pptx$/i.test(name)) return { kind: "presentation", name, blob: file, courseId };
  if (/\.ppt$/i.test(name)) {
    return { kind: "error", name, message: "Legacy .ppt needs the desktop app, or save it as .pptx." };
  }
  if (/\.doc$/i.test(name)) {
    return { kind: "error", name, message: "Legacy .doc needs the desktop app, or save it as .docx." };
  }
  if (file.type && file.type !== "application/pdf" && !/\.pdf$/i.test(name)) {
    return { kind: "error", name, message: `“${name}” isn't a PDF or presentation.` };
  }
  return { kind: "blob", name, blob: file, courseId };
}
