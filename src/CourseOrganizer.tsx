import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import type { CourseTreeNode, StudyCourse, StudyDocument } from "./study";
import { addFolder, deleteFolder, fileDocumentIds, folderPaths, moveFile, renameFolder } from "./courseTree";

interface Props {
  course: StudyCourse;
  currentDocumentId?: string;
  onOpenDocument: (document: StudyDocument) => void;
  onRemoveDocument: (id: string) => void;
  onUpdate: (update: (course: StudyCourse) => StudyCourse) => void;
  onAddFiles?: () => void;
}

const treeOf = (course: StudyCourse) => course.folder?.tree ?? [];

function NewFolder({ onAdd }: { onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  return <form className="library-new-folder" onSubmit={event => { event.preventDefault(); onAdd(name); setName(""); }}>
    <input aria-label="Folder name" autoFocus maxLength={80} placeholder="Folder name" value={name} onChange={event => setName(event.target.value)} />
    <button className="library-icon-button" type="submit" title="Create folder" aria-label="Create folder"><Icon name="check" size={14} /></button>
  </form>;
}

export function CourseOrganizer({ course, currentDocumentId, onOpenDocument, onRemoveDocument, onUpdate, onAddFiles }: Props) {
  const tree = treeOf(course);
  const grouped = fileDocumentIds(tree);
  const [addingTo, setAddingTo] = useState<string | null | undefined>(undefined);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [confirmTarget, setConfirmTarget] = useState<{ id: string; name: string; anchor: HTMLButtonElement } | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set(folderPaths(tree).map(folder => folder.id)));
  const documents = new Map(course.documents.map(document => [document.id, document]));
  const confirmRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const popover = confirmRef.current;
    if (!confirmTarget || !popover) return;
    const anchor = confirmTarget.anchor.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = Math.min(
      Math.max(margin, anchor.right - width),
      Math.max(margin, window.innerWidth - width - margin),
    );
    const below = anchor.bottom + gap;
    const top = below + height <= window.innerHeight - margin
      ? below
      : Math.max(margin, anchor.top - height - gap);
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  }, [confirmTarget]);

  useEffect(() => {
    if (!confirmTarget) return;
    const anchor = confirmTarget.anchor;
    const dismiss = (restoreFocus: boolean) => {
      setConfirmTarget(current => current?.id === confirmTarget.id ? null : current);
      if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (confirmRef.current?.contains(target) || anchor.contains(target)) return;
      dismiss(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && confirmRef.current?.contains(target)) return;
      dismiss(false);
    };
    const onResize = () => dismiss(false);
    const onBlur = () => dismiss(false);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
    };
  }, [confirmTarget]);

  const updateTree = (next: CourseTreeNode[]) => onUpdate(current => ({ ...current, folder: { name: current.folder?.name ?? current.name, tree: next } }));
  const toggle = (id: string) => setOpen(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const renderFolder = (node: Extract<CourseTreeNode, { kind: "folder" }>, depth: number) => {
    const isOpen = open.has(node.id);
    return <div key={node.id}>
      <div className="library-folder-row" style={{ paddingLeft: 8 + depth * 14, "--depth": depth } as CSSProperties}
        onDragOver={event => event.preventDefault()}
        onDrop={event => {
          event.preventDefault();
          event.stopPropagation();
          const id = event.dataTransfer.getData("text/course-document");
          if (id) updateTree(moveFile(tree, id, node.id));
        }}>
        <button className="library-folder-name" aria-expanded={isOpen} onClick={() => toggle(node.id)}>
          <Icon name={isOpen ? "chevronDown" : "chevronRight"} size={12} />
          <Icon name="folder" size={14} />
          <span title={node.path}>{renaming === node.id ? draftName : node.name}</span>
        </button>
        {renaming === node.id ? (
          <form className="library-new-folder" onSubmit={event => {
            event.preventDefault();
            updateTree(renameFolder(tree, node.id, draftName));
            setRenaming(null);
          }}>
            <input aria-label="Folder name" autoFocus maxLength={80} value={draftName} onChange={event => setDraftName(event.target.value)} />
            <button className="library-icon-button" type="submit" title="Save folder name" aria-label="Save folder name"><Icon name="check" size={14} /></button>
          </form>
        ) : (
          <span className="library-folder-actions">
            <button className="library-icon-button" title="Add files" aria-label={`Add files in ${node.name}`}
              onClick={() => onAddFiles?.()}><Icon name="plus" size={13} /></button>
            <button className="library-icon-button" title="Rename folder" aria-label={`Rename ${node.name}`}
              onClick={() => { setRenaming(node.id); setDraftName(node.name); }}><Icon name="edit" size={13} /></button>
            <button className="library-icon-button danger" title="Delete folder" aria-label={`Delete ${node.name}`}
              onClick={() => updateTree(deleteFolder(tree, node.id))}><Icon name="close" size={13} /></button>
          </span>
        )}
      </div>

      {isOpen && node.children.map(child => child.kind === "folder" ? renderFolder(child, depth + 1) : renderFile(child.documentId, child.name, child.path, depth + 1))}
    </div>;
  };

  const renderFile = (id: string, name: string, path: string, depth: number) => {
    if (!documents.has(id)) return null;
    const isCurrent = currentDocumentId === id;
    const confirming = confirmTarget?.id === id;
    return <div className={`library-document-item library-tree-file${isCurrent ? " current" : ""}${confirming ? " confirming" : ""}`}
      key={`${id}-${path}`} draggable={!confirming}
      onDragStart={event => event.dataTransfer.setData("text/course-document", id)}
      style={{ paddingLeft: 8 + depth * 14, "--depth": depth } as CSSProperties}>
      <button className={`library-document-row${isCurrent ? " current" : ""}`} title={path}
        aria-current={isCurrent ? "true" : undefined} onClick={() => {
          const document = documents.get(id);
          if (document) onOpenDocument(document);
        }}>
        <Icon name="file" size={14} />
        <span title={name}>{name}</span>
      </button>
      <button className="library-icon-button" title={`Remove ${name}`} aria-label={`Remove ${name}`}
        onPointerDown={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); setConfirmTarget(confirming ? null : { id, name, anchor: event.currentTarget }); }}>
        <Icon name="close" size={13} />
      </button>
    </div>
  };

  return <>
    <div className="library-organizer"
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        const id = event.dataTransfer.getData("text/course-document");
        if (id) updateTree(moveFile(tree, id, null));
      }}>
      <div className="library-organizer-head">
        <button className="library-import-url" onClick={() => setAddingTo(null)}><Icon name="folder" size={14} /> New folder</button>
      </div>
      {addingTo === null && <NewFolder onAdd={name => { updateTree(addFolder(tree, null, name)); setAddingTo(undefined); }} />}
      {tree.map(node => node.kind === "folder" ? renderFolder(node, 0) : renderFile(node.documentId, node.name, node.path, 0))}
      {course.documents.filter(document => !grouped.has(document.id)).map(document => renderFile(document.id, document.name, document.name, 0))}
      {!course.documents.length && !tree.length && <p className="library-course-empty">Import a file or folder to start studying.</p>}
    </div>
    {confirmTarget && createPortal(
      <div ref={confirmRef} className="library-confirm-popover" role="alertdialog" aria-label={`Remove ${confirmTarget.name}?`}>
        <p className="library-confirm-message">Remove “<strong title={confirmTarget.name}>{confirmTarget.name}</strong>”?</p>
        <div className="library-confirm-actions">
          <button type="button" className="btn ghost" autoFocus onClick={() => {
            const anchor = confirmTarget.anchor;
            setConfirmTarget(null);
            anchor.focus({ preventScroll: true });
          }}>Cancel</button>
          <button type="button" className="btn primary" onClick={() => {
            const id = confirmTarget.id;
            setConfirmTarget(null);
            onRemoveDocument(id);
          }}>Remove</button>
        </div>
      </div>,
      document.body,
    )}
  </>;
}

