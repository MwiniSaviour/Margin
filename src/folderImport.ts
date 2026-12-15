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

export async function pickCourseFolder(): Promise<FolderSelection | null> {
  const picked = window.studyGuideDesktop ? await desktopSource()
    : mobileSource ? await mobileSource.pick()
      : await browserSource();
  if (!picked) return null;
  const skipped: string[] = [];
  const files: FolderFile[] = [];
  let bytes = 0;
  for (const item of picked.files) {
    if (!SUPPORTED.test(item.name)) { skipped.push(`${item.path} (not a PDF or PPTX)`); continue; }
    if (files.length >= MAX_FILES) { skipped.push(`${item.path} (folder limit reached)`); continue; }
    if (bytes + item.file.size > MAX_BYTES) { skipped.push(`${item.path} (folder too large)`); continue; }
    bytes += item.file.size;
    files.push(item);
  }
  return { name: picked.name, tree: buildFolderTree(files), skipped };
}

export function filesIn(nodes: FolderNode[], ids: Set<string>): FolderFile[] {
  return folderFiles(nodes).filter(item => ids.has(`file:${item.path}`));
}
