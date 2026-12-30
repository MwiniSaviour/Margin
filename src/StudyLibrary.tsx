import { useEffect, useMemo, useRef, useState } from "react";
import { CourseOrganizer } from "./CourseOrganizer";
import { Icon } from "./icons";
import { getStudyWorkspace, normalizeCourseUrl, updateStudyWorkspace, type StudyCourse, type StudyDocument } from "./study";
import type { FolderNode, FolderSelection } from "./folderImport";
import { FolderReview } from "./CourseExplorer";
import { removeDocument as removeDocumentFromTree } from "./courseTree";
import { useOutsideClose } from "./useOutsideClose";

function fileIds(nodes: FolderNode[]): string[] {
  return nodes.flatMap(node => node.kind === "file" ? [node.id] : fileIds(node.children));
}

interface Props {
  currentDocument: StudyDocument;
  canSaveCurrent: boolean;
  onOpenDocument: (document: StudyDocument) => void;
  onOpenLink: (url: string, courseId: string) => void;
  onCourseChange: (course: StudyCourse | null) => void;
  onPickFolder: () => Promise<FolderSelection | null>;
  onImportFolder: (courseId: string, selection: FolderSelection, selected: Set<string>) => Promise<{ imported: number; skipped: number }>;
  onImportFiles: (files: FileList, courseId: string) => void;
}

export function StudyLibrary({ currentDocument, canSaveCurrent, onOpenDocument, onOpenLink, onCourseChange, onPickFolder, onImportFolder, onImportFiles }: Props) {
  const [courses, setCourses] = useState<StudyCourse[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [courseName, setCourseName] = useState("");
  const [addingCourse, setAddingCourse] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [addingLinkTo, setAddingLinkTo] = useState("");
  const [addTarget, setAddTarget] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const addMenu = useRef<HTMLDivElement>(null);
  useOutsideClose(addMenu, !!addTarget, () => setAddTarget(""));
  const [linkName, setLinkName] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState("");
  const [pendingFolder, setPendingFolder] = useState<{ courseId: string; selection: FolderSelection } | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState("");
  const currentCourseId = useMemo(
    () => courses.find(course => course.documents.some(document => document.id === currentDocument.id))?.id ?? "",
    [courses, currentDocument.id],
  );

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const workspace = await getStudyWorkspace();
      setCourses(workspace.courses);
      setSelectedId(current => workspace.courses.some(course => course.id === current)
        ? current : workspace.courses[0]?.id ?? "");
    } catch {
      setError("Couldn't load saved courses. Check storage access and try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    const channel = new BroadcastChannel("margin:study-changed");
    channel.onmessage = () => { void refresh(); };
    return () => channel.close();
  }, []);

  useEffect(() => {
    if (!currentCourseId) return;
    setExpanded(list => list.includes(currentCourseId) ? list : [...list, currentCourseId]);
  }, [currentCourseId]);

  useEffect(() => {
    const focusId = currentCourseId || selectedId;
    onCourseChange(courses.find(course => course.id === focusId) ?? null);
  }, [courses, selectedId, currentCourseId, onCourseChange]);

  const save = async (update: (current: StudyCourse[]) => StudyCourse[]) => {
    setError("");
    try {
      const workspace = await updateStudyWorkspace(current => ({ ...current, courses: update(current.courses) }));
      setCourses(workspace.courses);
      const channel = new BroadcastChannel("margin:study-changed");
      channel.postMessage({});
      channel.close();
      return true;
    } catch {
      setError("Couldn't save this course change. Check available storage and try again.");
      return false;
    }
  };

  const createCourse = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = courseName.trim();
    if (!name) return;
    const id = crypto.randomUUID();
    if (!await save(current => [...current, { id, name, documents: [], links: [] }])) return;
    setSelectedId(id);
    setExpanded(list => list.includes(id) ? list : [...list, id]);
    setCourseName("");
    setAddingCourse(false);
  };

  const addDocument = async (courseId: string, document: StudyDocument) => {
    await save(current => current.map(course => course.id !== courseId || course.documents.some(item => item.id === document.id)
      ? course : { ...course, documents: [...course.documents, document] }));
    setSelectedId(courseId);
    setExpanded(list => list.includes(courseId) ? list : [...list, courseId]);
  };

  const addLink = async (event: React.FormEvent, courseId: string) => {
    event.preventDefault();
    const url = normalizeCourseUrl(linkUrl);
    if (!url) { setLinkError("Enter a full http:// or https:// address."); return; }
    const name = linkName.trim() || new URL(url).hostname;
    const link = { id: crypto.randomUUID(), name: name.slice(0, 80), url };
    setLinkError("");
    if (!await save(current => current.map(course => course.id === courseId
      ? { ...course, links: [...(course.links ?? []), link] } : course))) return;
    setSelectedId(courseId);
    setExpanded(list => list.includes(courseId) ? list : [...list, courseId]);
    setAddingLinkTo("");
    setLinkName("");
    setLinkUrl("");
  };

  const chooseFolder = async (courseId: string) => {
    setFolderError("");
    setFolderBusy(true);
    try {
      const selection = await onPickFolder();
      if (!selection) return;
      setPendingFolder({ courseId, selection });
      setSelectedFiles(new Set(fileIds(selection.tree)));
      setSelectedId(courseId);
      setExpanded(list => list.includes(courseId) ? list : [...list, courseId]);
    } catch {
      setFolderError("Couldn't read that folder. Check access and try again.");
    } finally { setFolderBusy(false); }
  };

  const commitFolder = async (courseId: string) => {
    if (!pendingFolder) return;
    setFolderBusy(true);
    setFolderError("");
    try {
      const result = await onImportFolder(courseId, pendingFolder.selection, selectedFiles);
      if (result.imported) {
        setPendingFolder(null);
        setSelectedFiles(new Set());
        await refresh();
      } else setFolderError("No files could be imported from that folder.");
    } catch { setFolderError("Couldn't add those files. Try again."); }
    finally { setFolderBusy(false); }
  };

  const toggleSelected = (id: string) => setSelectedFiles(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const openDocument = (document: StudyDocument) => {
    onOpenDocument(document);
  };

  return (
    <div className="study-library">
      <input ref={fileInput} hidden type="file" multiple
        accept={window.marginDesktop ? "application/pdf,.pdf,.doc,.docx,.ppt,.pptx" : "application/pdf,.pdf,.docx,.pptx"}
        onChange={event => {
          const files = event.currentTarget.files;
          if (files?.length && addTarget) onImportFiles(files, addTarget);
          event.currentTarget.value = "";
          setAddTarget("");
        }} />
      <header className="study-library-head">
        <span><Icon name="book" size={15} /> Library (Courses)</span>
        <span className="study-library-actions">
          <button className="pill-btn" aria-label="Import folder" title="Import a course folder" disabled={!selectedId || folderBusy}
            onClick={() => void chooseFolder(selectedId)}><Icon name="folder" size={14} /></button>
          <button className="pill-btn" aria-label="Create course" title="Create course" onClick={() => setAddingCourse(value => !value)}>
            <Icon name="plus" size={15} />
          </button>
        </span>
      </header>
      {addingCourse && (
        <form className="study-course-form" onSubmit={event => void createCourse(event)}>
          <label htmlFor="study-course-name">Course name</label>
          <input id="study-course-name" autoFocus maxLength={80} value={courseName} onChange={event => setCourseName(event.target.value)}
            placeholder="For example, Machine Learning" />
          <div>
            <button type="button" className="link small" onClick={() => { setAddingCourse(false); setCourseName(""); }}>Cancel</button>
            <button type="submit" className="btn primary" disabled={!courseName.trim()}>Create</button>
          </div>
        </form>
      )}
      <div className="study-course-list">
        <div className="study-section-label">Courses</div>
        {loading ? <p className="study-library-empty">Loading courses…</p> : courses.length === 0 ? (
          <div className="study-library-empty">
            <p>Create a course to group documents and keep study materials together.</p>
            <button className="link small" onClick={() => setAddingCourse(true)}><Icon name="plus" size={14} /> Create a course</button>
          </div>
        ) : courses.map(course => {
          const isExpanded = expanded.includes(course.id);
          const reviewing = pendingFolder?.courseId === course.id ? pendingFolder.selection : null;
          const active = currentCourseId === course.id;
          return (
            <section className={`study-course${selectedId === course.id ? " selected" : ""}${active ? " active" : ""}`} key={course.id}>
              <button className="study-course-title" aria-expanded={isExpanded} onClick={() => {
                setSelectedId(course.id);
                setExpanded(list => isExpanded ? list.filter(id => id !== course.id) : [...list, course.id]);
              }}>
                <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size={14} />
                <Icon name="book" size={14} />
                <span title={course.name}>{course.name}</span>
                <small>{course.documents.length + (course.links?.length ?? 0)}</small>
              </button>
              {isExpanded && (
                <div className="study-course-documents">
                  {reviewing && <>
                    <div className="explorer-caption">Choose files to add</div>
                    <FolderReview selection={reviewing} selected={selectedFiles} onToggle={toggleSelected} skipped={reviewing.skipped} />
                    <div className="explorer-actions">
                      <button className="link small" onClick={() => { setPendingFolder(null); setSelectedFiles(new Set()); }}>Cancel</button>
                      <button className="btn primary" disabled={folderBusy || !selectedFiles.size}
                        onClick={() => void commitFolder(course.id)}>Add {selectedFiles.size} file{selectedFiles.size === 1 ? "" : "s"}</button>
                    </div>
                    {folderError && <p className="study-library-error" role="alert">{folderError}</p>}
                  </>}
                  {!reviewing && <CourseOrganizer course={course}
                    currentDocumentId={active ? currentDocument.id : undefined}
                    onOpenDocument={openDocument}
                    onRemoveDocument={documentId => void save(list => list.map(item => item.id === course.id
                      ? {
                          ...item,
                          documents: item.documents.filter(file => file.id !== documentId),
                          ...(item.folder ? { folder: { ...item.folder, tree: removeDocumentFromTree(item.folder.tree, documentId) } } : {}),
                        }
                      : item))}
                    onUpdate={update => void save(list => list.map(item => item.id === course.id ? update(item) : item))} />}
                  {(course.links ?? []).map(link => (
                    <div className="study-course-document study-course-link" key={link.id}>
                      <button title={link.url} onClick={() => onOpenLink(link.url, course.id)}>
                        <Icon name="link" size={13} /><span>{link.name}</span>
                      </button>
                      <button className="study-remove-document" title={`Remove ${link.name} from ${course.name}`} aria-label={`Remove ${link.name}`}
                        onClick={() => void save(list => list.map(item => item.id === course.id
                          ? { ...item, links: (item.links ?? []).filter(saved => saved.id !== link.id) } : item))}>
                        <Icon name="close" size={12} />
                      </button>
                    </div>
                  ))}
                  {addingLinkTo === course.id ? (
                    <form className="study-link-form" onSubmit={event => void addLink(event, course.id)}>
                      <label htmlFor={`study-link-name-${course.id}`}>Link name</label>
                      <input id={`study-link-name-${course.id}`} maxLength={80} placeholder="Optional name" value={linkName}
                        onChange={event => setLinkName(event.target.value)} />
                      <label htmlFor={`study-link-url-${course.id}`}>Web address</label>
                      <input id={`study-link-url-${course.id}`} type="url" required placeholder="https://example.com/notes" value={linkUrl}
                        onChange={event => setLinkUrl(event.target.value)} />
                      {linkError && <p className="study-library-error" role="alert">{linkError}</p>}
                      <div>
                        <button type="button" className="link small" onClick={() => { setAddingLinkTo(""); setLinkError(""); }}>Cancel</button>
                        <button type="submit" className="btn primary">Add link</button>
                      </div>
                    </form>
                  ) : (
                    <button className="study-add-document" onClick={() => { setAddingLinkTo(course.id); setLinkError(""); }}>
                      <Icon name="link" size={13} /> Add link
                    </button>
                  )}
                  <div className="study-add-wrap" ref={addTarget === course.id ? addMenu : undefined}>
                    <button className="study-add-document" onClick={() => setAddTarget(addTarget === course.id ? "" : course.id)}>
                      <Icon name="upload" size={13} /> Add file or folder
                    </button>
                    {addTarget === course.id && <div className="study-add-menu">
                      <button type="button" onClick={() => { setAddTarget(course.id); fileInput.current?.click(); }}>
                        <Icon name="file" size={13} /> Files
                      </button>
                      <button type="button" onClick={() => { setAddTarget(""); void chooseFolder(course.id); }}>
                        <Icon name="folder" size={13} /> Folder
                      </button>
                    </div>}
                  </div>
                  {canSaveCurrent && !course.documents.some(document => document.id === currentDocument.id) && (
                    <button className="study-add-document" onClick={() => void addDocument(course.id, currentDocument)}>
                      <Icon name="plus" size={13} /> Add current document
                    </button>
                  )}
                  {!canSaveCurrent && <p className="study-course-empty">Password-protected files cannot be added to saved courses.</p>}
                  {course.documents.length === 0 && (course.links?.length ?? 0) === 0 &&
                    <p className="study-course-empty">Add a PDF, Word document, presentation, or link to get started.</p>}
                </div>
              )}
            </section>
          );
        })}
      </div>
      {error && <p className="study-library-error" role="alert">{error}</p>}
    </div>
  );
}


