import type { CourseTreeNode, CourseTreeFolder, StudyDocument } from "./study";

const clone = (nodes: CourseTreeNode[]): CourseTreeNode[] => nodes.map(node => node.kind === "folder"
  ? { ...node, children: clone(node.children) } : { ...node });

function visit(nodes: CourseTreeNode[], folder: CourseTreeFolder, fn: (children: CourseTreeNode[], node: CourseTreeFolder) => CourseTreeNode[]): CourseTreeNode[] {
  return nodes.map(node => {
    if (node.kind !== "folder") return node;
    if (node.id === folder.id) return { ...node, children: fn(node.children, node) };
    return { ...node, children: visit(node.children, folder, fn) };
  });
}

export function folderPaths(nodes: CourseTreeNode[]): { id: string; name: string; path: string }[] {
  return nodes.flatMap(node => node.kind === "folder"
    ? [{ id: node.id, name: node.name, path: node.path }, ...folderPaths(node.children)] : []);
}

export function fileDocumentIds(nodes: CourseTreeNode[]): Set<string> {
  return new Set(nodes.flatMap(node => node.kind === "file" ? [node.documentId] : [...fileDocumentIds(node.children)]));
}

export function addFolder(nodes: CourseTreeNode[], parentId: string | null, name: string): CourseTreeNode[] {
  const clean = name.trim().slice(0, 80);
  if (!clean) return nodes;
  const parent = parentId ? folderPaths(nodes).find(item => item.id === parentId) : null;
  const node: CourseTreeFolder = {
    kind: "folder", id: crypto.randomUUID(), name: clean,
    path: parent ? `${parent.path}/${clean}` : clean, children: [],
  };
  if (!parent) return [...clone(nodes), node];
  return visit(nodes, { kind: "folder", id: parentId!, name: parent!.name, path: parent!.path, children: [] },
    children => [...children, node]);
}

export function renameFolder(nodes: CourseTreeNode[], id: string, name: string): CourseTreeNode[] {
  const clean = name.trim().slice(0, 80);
  if (!clean) return nodes;
  const update = (items: CourseTreeNode[], prefix: string): CourseTreeNode[] => items.map(node => {
    if (node.kind === "file") return node;
    const path = prefix ? `${prefix}/${node.name}` : node.name;
    if (node.id === id) {
      const path = prefix ? `${prefix}/${clean}` : clean;
      return { ...node, name: clean, path, children: update(node.children, path) };
    }
    return { ...node, path, children: update(node.children, path) };
  });
  return update(clone(nodes), "");
}

export function deleteFolder(nodes: CourseTreeNode[], id: string): CourseTreeNode[] {
  const list = (items: CourseTreeNode[]): CourseTreeFolder[] => items.flatMap(node => node.kind === "folder"
    ? [node, ...list(node.children)] : []);
  const target = list(nodes).find(folder => folder.id === id) ?? null;
  if (!target) return nodes;
  const rescued = (items: CourseTreeNode[]): CourseTreeNode[] => items.flatMap(node => node.kind === "file"
    ? [{ ...node, path: node.name }] : rescued(node.children));
  const remove = (items: CourseTreeNode[]): CourseTreeNode[] => items
    .filter(node => node.kind !== "folder" || node.id !== id)
    .map(node => node.kind === "folder" ? { ...node, children: remove(node.children) } : node);
  return [...remove(clone(nodes)), ...rescued(target.children)];
}

export function removeDocument(nodes: CourseTreeNode[], documentId: string): CourseTreeNode[] {
  const remove = (items: CourseTreeNode[]): CourseTreeNode[] => items
    .filter(node => node.kind !== "file" || node.documentId !== documentId)
    .map(node => node.kind === "folder" ? { ...node, children: remove(node.children) } : node);
  return remove(clone(nodes));
}

export function moveFile(nodes: CourseTreeNode[], documentId: string, targetId: string | null): CourseTreeNode[] {
  const target = targetId ? folderPaths(nodes).find(item => item.id === targetId) : null;
  const documents = (items: CourseTreeNode[]): StudyDocument[] => items.flatMap(node => node.kind === "file"
    ? [{ id: node.documentId, name: node.name }] : documents(node.children));
  const moved = documents(nodes).find(doc => doc.id === documentId);
  if (!moved) return nodes;
  const without = (items: CourseTreeNode[]): CourseTreeNode[] => items
    .filter(node => node.kind !== "file" || node.documentId !== documentId)
    .map(node => node.kind === "folder" ? { ...node, children: without(node.children) } : node);
  const roots = without(clone(nodes));
  const file: CourseTreeNode = { kind: "file", id: crypto.randomUUID(), name: moved.name, path: "", documentId };
  if (!target) return [...roots, file];
  return visit(roots, { kind: "folder", id: targetId!, name: target.name, path: target.path, children: [] },
    children => [...children, { ...file, path: `${target.path}/${moved.name}` }]);
}
