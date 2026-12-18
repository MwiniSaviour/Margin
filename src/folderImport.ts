const SUPPORTED = /\.(pdf|pptx)$/i;
const MAX_FILES = 200;
const MAX_BYTES = 200 * 1024 * 1024;

export interface FolderFile {
  name: string;
  path: string;
  file: File;
  /** Notes from a native PowerPoint conversion; present only for converted files. */
  notes?: SlideNote[];
  converted?: boolean;
}

export interface FolderSelection {
  name: string;
  tree: FolderNode[];
  skipped: string[];
}

export type FolderNode =
  | { kind: "folder"; id: string; name: string; path: string; children: FolderNode[] }
  | { kind: "file"; id: string; name: string; path: string; file: File; notes?: SlideNote[]; converted?: boolean };

export interface FolderSource {
  pick(): Promise<{ name: string; files: FolderFile[] } | null>;
}

let mobileSource: FolderSource | null = null;

/** The Capacitor app registers its own source; the UI stays the same. */
export function registerFolderSource(source: FolderSource | null) {
  mobileSource = source;
}

export function buildFolderTree(files: FolderFile[]): FolderNode[] {
  const roots: FolderNode[] = [];
  for (const item of files) {
    const parts = item.path.split("/").filter(Boolean);
    parts.pop();
    const name = item.name;
    let level = roots;
    let prefix = "";
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      let folder = level.find((node): node is Extract<FolderNode, { kind: "folder" }> => node.kind === "folder" && node.name === part);
      if (!folder) {
        folder = { kind: "folder", id: `folder:${prefix}`, name: part, path: prefix, children: [] };
        level.push(folder);
      }
      level = folder.children;
    }
    level.push({
      kind: "file",
      id: `file:${item.path}`,
      name,
      path: item.path,
      file: item.file,
      notes: item.notes,
      converted: item.converted,
    });
  }
  const sort = (nodes: FolderNode[]): FolderNode[] => nodes
    .map(node => node.kind === "folder" ? { ...node, children: sort(node.children) } : node)
    .sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1);
  return sort(roots);
}

async function desktopSource(): Promise<{ name: string; files: FolderFile[] } | null> {
  const picked = await window.studyGuideDesktop!.pickCourseFolder();
  if (!picked) return null;
  return {
    name: picked.name,
    files: picked.files.map(item => ({
      name: item.name,
      path: item.path,
      file: new File([new Uint8Array(item.data)], item.name, { type: "application/pdf" }),
      notes: item.notes,
      converted: item.converted,
    })),
  };
}

function browserSource(): Promise<{ name: string; files: FolderFile[] } | null> {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.setAttribute("webkitdirectory", "");
  input.style.display = "none";
  document.body.append(input);
  return new Promise(resolve => {
    let finished = false;
    const cleanup = () => { input.remove(); window.removeEventListener("focus", onFocus); };
    const finish = (value: { name: string; files: FolderFile[] } | null) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(value);
    };
    const onFocus = () => window.setTimeout(() => {
      if (!finished && !input.files?.length) finish(null);
    }, 700);
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      const root = files[0]?.webkitRelativePath?.split("/")[0] ?? "Folder";
      finish({ name: root, files: files.map(file => ({
        name: file.name,
        path: file.webkitRelativePath || file.name,
        file,
      })) });
    });
    window.addEventListener("focus", onFocus);
    input.click();
  });
}

export function folderFiles(nodes: FolderNode[]): FolderFile[] {
  return nodes.flatMap(node => node.kind === "file"
    ? [{ name: node.name, path: node.path, file: node.file, notes: node.notes, converted: node.converted }]
    : folderFiles(node.children));
}

function selectionFromFiles(name: string, input: FolderFile[]): FolderSelection {
  const skipped: string[] = [];
  const files: FolderFile[] = [];
  let bytes = 0;
  for (const item of input) {
    if (!SUPPORTED.test(item.name)) { skipped.push(`${item.path} (not a PDF or PPTX)`); continue; }
    if (files.length >= MAX_FILES) { skipped.push(`${item.path} (folder limit reached)`); continue; }
    if (bytes + item.file.size > MAX_BYTES) { skipped.push(`${item.path} (folder too large)`); continue; }
    bytes += item.file.size;
    files.push(item);
  }
  return { name, tree: buildFolderTree(files), skipped };
}

export async function pickCourseFolder(): Promise<FolderSelection | null> {
  const picked = window.studyGuideDesktop ? await desktopSource()
    : mobileSource ? await mobileSource.pick()
      : await browserSource();
  if (!picked) return null;
  return selectionFromFiles(picked.name, picked.files);
}

function entryPath(entry: FileSystemEntry): string {
  return entry.fullPath.replace(/^\/+/, "") || entry.name;
}

function fileFromEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function directoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const entries: FileSystemEntry[] = [];
    const next = () => reader.readEntries(batch => {
      if (!batch.length) { resolve(entries); return; }
      entries.push(...batch);
      next();
    }, reject);
    next();
  });
}

/**
 * Reads folders dragged from the file manager. Chromium exposes the entries
 * behind a drop; plain file drops return null so the existing file import handles them.
 */
export async function droppedFolderSelection(dataTransfer: DataTransfer | null): Promise<FolderSelection | null> {
  if (!dataTransfer) return null;
  const entries: FileSystemEntry[] = [];
  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind !== "file" || typeof item.webkitGetAsEntry !== "function") continue;
    const entry = item.webkitGetAsEntry();
    if (entry) entries.push(entry);
  }
  const folders = entries.filter(entry => entry.isDirectory);
  if (!folders.length) return null;
  const files: FolderFile[] = [];
  let seen = 0;
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (seen++ > 2000) return;
    if (entry.isFile) {
      const file = entry as FileSystemFileEntry;
      if (!SUPPORTED.test(file.name)) return;
      try {
        files.push({ name: file.name, path: entryPath(file), file: await fileFromEntry(file) });
      } catch {
        // An unreadable file is skipped; the rest of the folder still imports.
      }
      return;
    }
    if (!entry.isDirectory) return;
    const children = await directoryEntries((entry as FileSystemDirectoryEntry).createReader());
    for (const child of children) await walk(child);
  };
  for (const entry of entries) await walk(entry);
  return selectionFromFiles(folders.length === 1 ? folders[0].name : "Dropped files", files);
}

export function filesIn(nodes: FolderNode[], ids: Set<string>): FolderFile[] {
  return folderFiles(nodes).filter(item => ids.has(`file:${item.path}`));
}
