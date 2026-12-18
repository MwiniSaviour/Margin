import { useEffect, useMemo, useRef, useState } from "react";
import { clearRecent, listRecent, type RecentFile } from "./recent";
import { CourseOrganizer } from "./CourseOrganizer";
import { FolderReview } from "./CourseExplorer";
import { droppedFolderSelection, folderFiles, type FolderSelection } from "./folderImport";
import { Icon } from "./icons";
import { PayPanel } from "./components/PayPanel";
import { PurchaseHistoryPage } from "./components/PurchaseHistoryPage";
import { usePayments } from "./payments/usePayments";
import { formatBytes, Modal } from "./Dialogs";
import { useOutsideClose } from "./useOutsideClose";
import { updateSummary } from "./updates";
import {
  courseProgress,
  getDocumentStudy,
  getStudyActivities,
  getStudyWorkspace,
  normalizeCourseUrl,
  studyInsights,
  updateStudyWorkspace,
  type DocumentStudy,
  type StudyActivity,
  type StudyCourse,
  type StudyDocument,
} from "./study";

function timeAgo(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatDuration(minutes: number) {
  if (minutes < 1) return `${Math.round(minutes * 60)} sec`;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const remaining = Math.round(minutes % 60);
  return remaining ? `${hours}h ${remaining}m` : `${hours}h`;
}

function comparePercent(current: number, previous: number, period: string) {
  if (previous <= 0) return current > 0 ? "New in this period" : "No data for the previous period";
  const change = Math.round((current / previous - 1) * 100);
  return `${change > 0 ? "+" : ""}${change}% vs ${period}`;
}

function compareWeeks(current: number, previous: number) {
  return comparePercent(current, previous, "previous 7 days");
}

function UpdateLine({ status }: { status: UpdateStatus }) {
  const desktop = window.studyGuideDesktop!;
  const check = (
    <button className="link version-action" onClick={() => desktop.checkForUpdates()}>
      Check for updates
    </button>
  );
  switch (status.state) {
    case "ready":
      return (
        <>
          {" · "}
          <button className="link version-action" onClick={() => desktop.installUpdate()}>
            Restart to update to {status.version}
          </button>
        </>
      );
    case "latest":
      return <> · Up to date · {check}</>;
    case "error":
      return (
        <>
          <span title={status.message}> · Couldn't check for updates</span> · {check}
        </>
      );
    case "available":
      return (
        <>
          {" · "}
          <button className="link version-action" onClick={() => void desktop.openDownload()}>
            Download studyGuide {status.version}
          </button>
        </>
      );
    case "idle":
      return <> · {check}</>;
    default:
      return <> · {updateSummary(status)}</>;
  }
}

interface Activity {
  id: string;
  title: string;
  course: string;
  action: string;
  time: number;
}

interface Props {
  active: boolean;
  onOpenUrl: () => void;
  onOpenRecent: (file: RecentFile) => void;
  onOpenCourseDocument: (document: StudyDocument) => void;
  onImportToCourse: (courseId: string, files: FileList) => void;
  onImportUrlToCourse: (courseId: string) => void;
  onOpenCourseLink: (url: string, courseId: string) => void;
  onPickFolder: () => Promise<FolderSelection | null>;
  onImportFolder: (courseId: string, selection: FolderSelection, selected: Set<string>) => Promise<{ imported: number; skipped: number }>;
  onUpdateCourse: (courseId: string, update: (course: StudyCourse) => StudyCourse) => void;
  onOpenSettings: () => void;
  onQuickAdd: () => void;
  onSample: () => void;
  loading: boolean;
}

interface CourseCardProps {
  course: StudyCourse;
  recent: RecentFile[];
  progress: ReturnType<typeof courseProgress>;
  expanded: boolean;
  loading: boolean;
  onToggle: () => void;
  onImport: (files: FileList) => void;
  onImportUrl: () => void;
  onOpenRecent: (file: RecentFile) => void;
  onOpenCourseDocument: (document: StudyDocument) => void;
  onAddLink: (name: string, url: string) => void;
  onOpenLink: (url: string) => void;
  onPickFolder: () => Promise<FolderSelection | null>;
  onImportFolder: (selection: FolderSelection, selected: Set<string>) => Promise<{ imported: number; skipped: number }>;
  onUpdateCourse: (update: (course: StudyCourse) => StudyCourse) => void;
  onRemoveLink: (linkId: string) => void;
  onRemoveDocument: (documentId: string) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}

function CourseCard({
  course,
  recent,
  progress,
  expanded,
  loading,
  onToggle,
  onImport,
  onImportUrl,
  onOpenRecent,
  onOpenCourseDocument,
  onAddLink,
  onOpenLink,
  onPickFolder,
  onImportFolder,
  onUpdateCourse,
  onRemoveLink,
  onRemoveDocument,
  onRename,
  onDelete,
}: CourseCardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(course.name);
  const [dragging, setDragging] = useState(false);
  const [addingLink, setAddingLink] = useState(false);
  const [linkName, setLinkName] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [pendingFolder, setPendingFolder] = useState<FolderSelection | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const importMenu = useRef<HTMLDivElement>(null);
  const addFileMenu = useRef<HTMLDivElement>(null);
  const dropDepth = useRef(0);
  useOutsideClose(importMenu, importOpen, () => setImportOpen(false));
  useOutsideClose(addFileMenu, addOpen, () => setAddOpen(false));

  const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types ?? []).includes("Files");
  const startDrop = (event: React.DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dropDepth.current += 1;
    setImportError("");
    setDragging(true);
  };
  const leaveDrop = (event: React.DragEvent) => {
    if (!hasFiles(event)) return;
    dropDepth.current = Math.max(0, dropDepth.current - 1);
    if (!dropDepth.current) setDragging(false);
  };
  const overDrop = (event: React.DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };
  const dropFiles = async (event: React.DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dropDepth.current = 0;
    setDragging(false);
    const files = event.dataTransfer.files;
    try {
      const selection = await droppedFolderSelection(event.dataTransfer);
      if (selection) {
        const dropped = folderFiles(selection.tree);
        if (!dropped.length) {
          setImportError(`No PDF or PowerPoint files found in “${selection.name}”.`);
          return;
        }
        setPendingFolder(selection);
        setSelectedFiles(new Set(dropped.map(file => `file:${file.path}`)));
        setImportOpen(false);
        return;
      }
    } catch {
      setImportError("Couldn't read that folder. Check access and try again.");
      return;
    }
    if (files.length) importFiles(files);
  };

  const saveName = () => {
    const name = draftName.trim();
    if (name) onRename(name);
    else setDraftName(course.name);
    setRenaming(false);
  };

  const importFiles = (files: FileList | null) => {
    if (files?.length) onImport(files);
    if (inputRef.current) inputRef.current.value = "";
  };

  const chooseFolder = async () => {
    setImportOpen(false);
    setImportError("");
    setImporting(true);
    try {
      const selection = await onPickFolder();
      if (selection) {
        setPendingFolder(selection);
        setSelectedFiles(new Set(folderFiles(selection.tree).map(file => `file:${file.path}`)));
      }
    } catch { setImportError("Couldn't read that folder. Check access and try again."); }
    finally { setImporting(false); }
  };

  const commitFolder = async () => {
    if (!pendingFolder) return;
    setImporting(true);
    setImportError("");
    try {
      const result = await onImportFolder(pendingFolder, selectedFiles);
      if (result.imported) setPendingFolder(null);
      else setImportError("No files could be imported from that folder.");
    } catch { setImportError("Couldn't add those files. Try again."); }
    finally { setImporting(false); }
  };

  const toggleFile = (id: string) => setSelectedFiles(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submitLink = (event: React.FormEvent) => {
    event.preventDefault();
    const url = normalizeCourseUrl(linkUrl);
    if (!url) { setLinkError("Enter a full http:// or https:// address."); return; }
    onAddLink(linkName.trim() || new URL(url).hostname, url);
    setLinkName("");
    setLinkUrl("");
    setLinkError("");
    setAddingLink(false);
  };

  const toggleFromCard = (event: React.MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    const target = event.target as Element;
    if (target.closest("button, a, input, select, textarea, label, form, [contenteditable='true'], [role='menu']")) return;
    onToggle();
  };

  return (
    <article
      className={`library-course-card${expanded ? " expanded" : ""}${dragging ? " dragging" : ""}`}
      onClick={toggleFromCard}
      onDragEnter={startDrop}
      onDragOver={overDrop}
      onDragLeave={leaveDrop}
      onDrop={dropFiles}
    >
      <header className="library-course-head">
        <button className="library-course-title" aria-expanded={expanded} onClick={onToggle}>
          <span className="library-course-mark"><Icon name="book" size={17} /></span>
          <span className="library-course-heading">
            <strong title={course.name}>{course.name}</strong>
            <small>{progress.documents + (course.links?.length ?? 0)} {progress.documents + (course.links?.length ?? 0) === 1 ? "item" : "items"}</small>
          </span>
          <Icon name={expanded ? "chevronDown" : "chevronRight"} size={16} />
        </button>
        <div className="library-course-actions">
          <button className="library-icon-button" title="Rename course" aria-label={`Rename ${course.name}`}
            onClick={() => { setDraftName(course.name); setRenaming(value => !value); }}>
            <Icon name="edit" size={15} />
          </button>
          <button className="library-icon-button danger" title="Delete course" aria-label={`Delete ${course.name}`}
            onClick={onDelete}>
            <Icon name="trash" size={15} />
          </button>
        </div>
      </header>

      {renaming && (
        <form className="library-rename" onSubmit={event => { event.preventDefault(); saveName(); }}>
          <input autoFocus maxLength={80} aria-label="Course name" value={draftName}
            onChange={event => setDraftName(event.target.value)} />
          <button className="library-icon-button" type="submit" title="Save course name" aria-label="Save course name">
            <Icon name="check" size={15} />
          </button>
          <button className="library-icon-button" type="button" title="Cancel" aria-label="Cancel rename"
            onClick={() => setRenaming(false)}><Icon name="close" size={15} /></button>
        </form>
      )}

      <div className="library-progress">
        <div className="library-progress-line">
          <span>Study progress</span>
          <strong>{progress.percent}%</strong>
        </div>
        <div className="library-progress-track" role="progressbar" aria-label={`${course.name} study progress`}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
          <span style={{ width: `${progress.percent}%` }} />
        </div>
      </div>

      <div className="library-course-metrics">
        <span><strong>{progress.completedQuizzes}/{progress.quizzes}</strong> quizzes</span>
        <span><strong>{progress.reviewedCards}/{progress.cards}</strong> cards reviewed</span>
        <span><strong>{progress.dueCards}</strong> due</span>
      </div>

      <div className="library-import">
        <input ref={inputRef} type="file" multiple hidden accept={window.studyGuideDesktop
          ? "application/pdf,.pdf,.doc,.docx,.ppt,.pptx" : "application/pdf,.pdf,.docx,.pptx"}
          onChange={event => importFiles(event.currentTarget.files)} />
        <div className="library-import-menu" ref={importMenu}>
          <button className="library-import-button" disabled={loading || importing} onClick={() => setImportOpen(value => !value)}>
            <Icon name="upload" size={15} />
            <span>{loading || importing ? "Opening…" : "Import"}</span>
            <Icon name="chevronDown" size={12} />
          </button>
          {importOpen && <div className="library-import-options">
            <button onClick={() => { setImportOpen(false); inputRef.current?.click(); }}><Icon name="file" size={14} /> Files</button>
            <button onClick={() => void chooseFolder()}><Icon name="folder" size={14} /> Folder</button>
          </div>}
        </div>
        <span className="library-import-hint">Drop files or a folder here</span>
        <button className="library-import-url" disabled={loading} onClick={onImportUrl}>
          <Icon name="link" size={13} /> From URL
        </button>
        <button className="library-import-url" onClick={() => setAddingLink(value => !value)}>
          <Icon name="plus" size={13} /> Add link
        </button>
      </div>

      {pendingFolder && <>
        <FolderReview selection={pendingFolder} selected={selectedFiles} onToggle={toggleFile} skipped={pendingFolder.skipped} />
        <div className="library-import-review">
          <button className="link" onClick={() => setPendingFolder(null)}>Cancel</button>
          <button className="library-create-button" disabled={importing || !selectedFiles.size} onClick={() => void commitFolder()}>
            Add {selectedFiles.size} file{selectedFiles.size === 1 ? "" : "s"}
          </button>
        </div>
      </>}
      {importError && <p className="library-error" role="alert">{importError}</p>}

      {addingLink && (
        <form className="library-add-link" onSubmit={submitLink}>
          <label htmlFor={`library-link-name-${course.id}`}>Link name</label>
          <input id={`library-link-name-${course.id}`} maxLength={80} placeholder="Optional name" value={linkName}
            onChange={event => setLinkName(event.target.value)} />
          <label htmlFor={`library-link-url-${course.id}`}>Web address</label>
          <input id={`library-link-url-${course.id}`} type="url" required placeholder="https://example.com/notes" value={linkUrl}
            onChange={event => setLinkUrl(event.target.value)} />
          {linkError && <p className="library-error" role="alert">{linkError}</p>}
          <div>
            <button type="button" className="link" onClick={() => { setAddingLink(false); setLinkError(""); }}>Cancel</button>
            <button type="submit" className="library-create-button">Add link</button>
          </div>
        </form>
      )}

      {expanded && (
        <div className="library-course-detail">
          <CourseOrganizer course={course} onOpenDocument={document => {
            const file = recent.find(item => item.id === document.id);
            if (file) onOpenRecent(file);
            else onOpenCourseDocument(document);
          }} onRemoveDocument={onRemoveDocument} onUpdate={onUpdateCourse} onAddFiles={() => inputRef.current?.click()} />
          {(course.links ?? []).length > 0 && (
            <div className="library-document-list library-link-list">
              {(course.links ?? []).map(link => (
                <div className="library-document-item" key={link.id}>
                  <button className="library-document-row" title={link.url} onClick={() => onOpenLink(link.url)}>
                    <Icon name="link" size={14} />
                    <span title={link.name}>{link.name}</span>
                    <small>Open</small>
                  </button>
                  <button className="library-icon-button" title={`Remove ${link.name} from ${course.name}`}
                    aria-label={`Remove ${link.name}`} onClick={() => onRemoveLink(link.id)}>
                    <Icon name="close" size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="library-add-files" ref={addFileMenu}>
            <button type="button" className="library-add-recent" onClick={() => setAddOpen(value => !value)}>
              <Icon name="plus" size={14} />
              <span>Add file or folder</span>
              <Icon name="chevronDown" size={12} />
            </button>
            {addOpen && <div className="library-add-files-menu">
              <button type="button" onClick={() => { setAddOpen(false); inputRef.current?.click(); }}><Icon name="file" size={14} /> Files</button>
              <button type="button" onClick={() => { setAddOpen(false); void chooseFolder(); }}><Icon name="folder" size={14} /> Folder</button>
            </div>}
          </div>
        </div>
      )}

      <button className="library-card-toggle" onClick={onToggle}>
        {expanded ? "Hide course files" : "View course"}
        <Icon name={expanded ? "chevronUp" : "chevronDown"} size={14} />
      </button>
    </article>
  );
}

export function Welcome({
  active,
  onOpenUrl,
  onOpenRecent,
  onOpenCourseDocument,
  onImportToCourse,
  onImportUrlToCourse,
  onPickFolder,
  onImportFolder,
  onUpdateCourse,
  onOpenCourseLink,
  onOpenSettings,
  onQuickAdd,
  onSample,
  loading,
}: Props) {
  const [courses, setCourses] = useState<StudyCourse[]>([]);
  const [recent, setRecent] = useState<RecentFile[]>([]);
  const [studies, setStudies] = useState<Map<string, DocumentStudy>>(new Map());
  const [studyActivities, setStudyActivities] = useState<StudyActivity[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [courseName, setCourseName] = useState("");
  const [courseError, setCourseError] = useState("");
  const [creating, setCreating] = useState(false);
  const newCourseFileRef = useRef<HTMLInputElement>(null);
  const courseNameRef = useRef<HTMLInputElement>(null);
  const pendingCourseId = useRef<string | null>(null);
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [error, setError] = useState("");
  const [recentError, setRecentError] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [welcomeView, setWelcomeView] = useState<"dashboard" | "courses" | "pay" | "history">("dashboard");
  const payments = usePayments();
  const [trialReminderClosed, setTrialReminderClosed] = useState(false);

  useEffect(() => {
    window.studyGuideDesktop?.getAppInfo().then(info => setVersion(info.version)).catch(() => {});
    return window.studyGuideDesktop?.onUpdateStatus?.(setUpdate);
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const refresh = async () => {
      setLoadingLibrary(true);
      setError("");
      try {
        const [workspace, files, activities] = await Promise.all([getStudyWorkspace(), listRecent(), getStudyActivities()]);
        const documentIds = [...new Set(workspace.courses.flatMap(course => course.documents.map(document => document.id)))];
        const documentStudies = await Promise.all(documentIds.map(async id => [id, await getDocumentStudy(id)] as const));
        if (cancelled) return;
        setCourses(workspace.courses);
        setRecent(files);
        setStudies(new Map(documentStudies));
        setStudyActivities(activities);
        setExpanded(current => current && workspace.courses.some(course => course.id === current)
          ? current : workspace.courses[0]?.id ?? null);
      } catch {
        if (!cancelled) setError("Couldn't load your course library. Check storage access and try again.");
      } finally {
        if (!cancelled) setLoadingLibrary(false);
      }
    };
    void refresh();
    const channel = new BroadcastChannel("studyguide:study-changed");
    channel.onmessage = () => { void refresh(); };
    return () => { cancelled = true; channel.close(); };
  }, [active]);

  const recentById = useMemo(() => new Map(recent.map(file => [file.id, file])), [recent]);
  const activities = useMemo(() => {
    const result: Activity[] = [];
    for (const course of courses) {
      for (const document of course.documents) {
        const file = recentById.get(document.id);
        if (file) result.push({
          id: `${course.id}:${document.id}:opened`,
          title: document.name,
          course: course.name,
          action: "Opened",
          time: file.openedAt,
        });
        const study = studies.get(document.id);
        if (study?.lastAttempt) result.push({
          id: `${course.id}:${document.id}:quiz`,
          title: document.name,
          course: course.name,
          action: `Quiz · ${study.lastAttempt.correct}/${study.lastAttempt.total}`,
          time: study.lastAttempt.completedAt,
        });
        for (const card of study?.flashcards ?? []) {
          if (card.lastReviewedAt) result.push({
            id: `${course.id}:${document.id}:${card.id}`,
            title: card.front,
            course: course.name,
            action: "Flashcard reviewed",
            time: card.lastReviewedAt,
          });
        }
      }
    }
    return result.filter(activity => activity.time > 0).sort((a, b) => b.time - a.time).slice(0, 6);
  }, [courses, recentById, studies]);

  const persistCourses = async (updateCourses: (current: StudyCourse[]) => StudyCourse[]) => {
    setError("");
    try {
      const saved = await updateStudyWorkspace(current => ({ ...current, courses: updateCourses(current.courses) }));
      setCourses(saved.courses);
      const channel = new BroadcastChannel("studyguide:study-changed");
      channel.postMessage({});
      channel.close();
      return true;
    } catch {
      setError("Couldn't save this course change. Check available storage and try again.");
      return false;
    }
  };

  const updateCourse = async (courseId: string, update: (course: StudyCourse) => StudyCourse) => {
    await persistCourses(current => current.map(course => course.id === courseId ? update(course) : course));
  };

  const openCreateCourse = () => {
    setCourseError("");
    setCreating(true);
  };

  const requireCourseName = () => {
    if (courseName.trim()) {
      setCourseError("");
      return true;
    }
    setCourseError("Enter a course name first.");
    courseNameRef.current?.focus();
    return false;
  };

  const createCourse = async (name: string) => {
    const clean = name.trim();
    if (!clean) return null;
    const id = crypto.randomUUID();
    if (!await persistCourses(current => [...current, { id, name: clean, documents: [], links: [] }])) return null;
    setExpanded(id);
    setCourseName("");
    setCourseError("");
    setCreating(false);
    return id;
  };

  const createCourseWithFiles = async () => {
    if (!requireCourseName()) return;
    const id = await createCourse(courseName);
    if (!id) return;
    pendingCourseId.current = id;
    newCourseFileRef.current?.click();
  };

  const createCourseWithFolder = async () => {
    if (!requireCourseName()) return;
    const id = await createCourse(courseName);
    if (!id) return;
    try {
      const selection = await onPickFolder();
      if (!selection) return;
      const selected = new Set(folderFiles(selection.tree).map(file => `file:${file.path}`));
      await onImportFolder(id, selection, selected);
    } catch {
      setError("Couldn't read that folder. Check access and try again.");
    }
  };

  const createCourseWithUrl = async () => {
    if (!requireCourseName()) return;
    const id = await createCourse(courseName);
    if (id) onImportUrlToCourse(id);
  };

  const addLink = (courseId: string, name: string, url: string) => {
    void persistCourses(current => current.map(course => course.id === courseId ? {
      ...course,
      links: [...(course.links ?? []), { id: crypto.randomUUID(), name, url }],
    } : course));
  };

  const removeLink = (courseId: string, linkId: string) => {
    void persistCourses(current => current.map(course => course.id === courseId ? {
      ...course,
      links: (course.links ?? []).filter(link => link.id !== linkId),
    } : course));
  };

  const removeDocument = (courseId: string, documentId: string) => {
    void persistCourses(current => current.map(course => course.id === courseId ? {
      ...course,
      documents: course.documents.filter(document => document.id !== documentId),
    } : course));
  };

  const forgetAllRecent = async () => {
    if (!window.confirm("Remove all recent files and all saved recognized text from this device?")) return;
    try {
      await clearRecent();
      setRecent([]);
      setRecentError("");
    } catch {
      setRecentError("Couldn't clear recent files and recognized text. Please try again.");
    }
  };

  const renameCourse = (courseId: string, name: string) => {
    void persistCourses(current => current.map(course => course.id === courseId ? { ...course, name } : course));
  };

  const deleteCourse = (course: StudyCourse) => {
    if (!window.confirm(`Delete “${course.name}” from your library? Its documents and study materials will remain on this device.`)) return;
    void persistCourses(current => current.filter(item => item.id !== course.id));
    if (expanded === course.id) setExpanded(null);
  };

  const progressByCourse = useMemo(() => new Map(courses.map(course =>
    [course.id, courseProgress(course, recentById, studies)])), [courses, recentById, studies]);
  const courseDocumentIds = useMemo(() => new Set(courses.flatMap(course =>
    course.documents.map(document => document.id))), [courses]);
  const insights = useMemo(() => studyInsights(studyActivities, courseDocumentIds),
    [studyActivities, courseDocumentIds]);
  const totalDueCards = [...progressByCourse.values()].reduce((sum, progress) => sum + progress.dueCards, 0);
  const maxDailyMinutes = Math.max(...insights.dailyMinutes.map(day => day.minutes), 0);
  const hasReadingSpeed = insights.readingWpm !== null;
  const hasStudyTime = insights.minutesThisWeek > 0;
  const hasTestAccuracy = insights.testAccuracy !== null;
  const hasConsistency = insights.daysThisWeek > 0 || insights.currentStreak > 0;
  const hasHealth = totalDueCards > 0 || (insights.testAccuracy !== null && insights.testAccuracy < 70) || insights.daysThisWeek > 0;
  const firstDueFile = courses.flatMap(course => course.documents).find(document => {
    const saved = studies.get(document.id);
    return saved?.flashcards.some(card => (card.reviews ?? (card.intervalDays > 0 ? 1 : 0)) > 0 &&
      card.dueAt <= Date.now() && recentById.has(document.id));
  });

  const renderCourses = () => loadingLibrary ? (
    <p className="library-loading" role="status">Loading your courses…</p>
  ) : courses.length ? (
    <section className="library-course-grid" aria-label="Your courses">
      {courses.map(course => (
        <CourseCard key={course.id} course={course} recent={recent}
          progress={progressByCourse.get(course.id)!}
          expanded={expanded === course.id} loading={loading}
          onToggle={() => setExpanded(current => current === course.id ? null : course.id)}
          onImport={files => onImportToCourse(course.id, files)}
          onImportUrl={() => onImportUrlToCourse(course.id)}
          onOpenRecent={onOpenRecent}
          onOpenCourseDocument={onOpenCourseDocument}
          onPickFolder={onPickFolder}
          onImportFolder={(selection, selected) => onImportFolder(course.id, selection, selected)}
          onUpdateCourse={update => void updateCourse(course.id, update)}
          onAddLink={(name, url) => addLink(course.id, name, url)}
          onOpenLink={url => onOpenCourseLink(url, course.id)}
          onRemoveLink={linkId => removeLink(course.id, linkId)}
          onRemoveDocument={documentId => removeDocument(course.id, documentId)}
          onRename={name => renameCourse(course.id, name)}
          onDelete={() => deleteCourse(course)}
        />
      ))}
    </section>
  ) : (
    <section className="library-empty">
      <span className="library-empty-icon"><Icon name="book" size={23} /></span>
      <h3>Start with a course</h3>
      <p>Create a course, then add its readings. studyGuide will keep quizzes, flashcards, and your reading progress together.</p>
      <button className="library-create-button" onClick={openCreateCourse}>
        <Icon name="plus" size={16} /> Create your first course
      </button>
    </section>
  );

  return (
    <div className="welcome library-welcome" data-platform={window.studyGuideDesktop?.platform}>
      <div className="welcome-inner library-inner">
        {creating && (
          <Modal title="Create course" onClose={() => { setCreating(false); setCourseName(""); setCourseError(""); }}>
            <form className="create-course-form" onSubmit={event => { event.preventDefault(); if (requireCourseName()) void createCourse(courseName); }}>
              <label htmlFor="new-course-name">Course name</label>
              <input id="new-course-name" ref={courseNameRef} autoFocus maxLength={80} placeholder="e.g. Human biology"
                value={courseName} onChange={event => { setCourseName(event.target.value); setCourseError(""); }} />
              {courseError && <p className="library-error" role="alert">{courseError}</p>}
              <input ref={newCourseFileRef} type="file" multiple hidden accept={window.studyGuideDesktop
                ? "application/pdf,.pdf,.doc,.docx,.ppt,.pptx" : "application/pdf,.pdf,.pptx"}
                onChange={event => {
                  const id = pendingCourseId.current;
                  if (id && event.currentTarget.files) onImportToCourse(id, event.currentTarget.files);
                  pendingCourseId.current = null;
                  event.currentTarget.value = "";
                }} />
              <div className="create-course-imports">
                <button type="button" onClick={() => void createCourseWithFiles()}><Icon name="file" size={16} /> Files</button>
                <button type="button" onClick={() => void createCourseWithFolder()}><Icon name="folder" size={16} /> Folder</button>
                <button type="button" onClick={() => void createCourseWithUrl()}><Icon name="link" size={16} /> From URL</button>
              </div>
              <div className="create-course-actions">
                <button className="library-create-button" type="submit" disabled={!courseName.trim()}>Create course</button>
                <button className="link" type="button" onClick={() => { setCreating(false); setCourseName(""); setCourseError(""); }}>Cancel</button>
              </div>
            </form>
          </Modal>
        )}

        {welcomeView === "dashboard" ? (
        <>
        {payments.enabled && payments.status === "Trialing" && payments.trialDaysLeft <= 3 && !trialReminderClosed && (
          <div className="trial-reminder" role="status">
            <span>Your trial ends after {payments.trialDaysLeft} days. Pay to keep access.</span>
            <button className="link" onClick={() => setTrialReminderClosed(true)}>Dismiss</button>
          </div>
        )}
        <header className="library-topline">
          <div className="library-brand"><img className="library-brand-mark" src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" />studyGuide / Library</div>
          <nav className="library-quick-links" aria-label="Library actions">
            <button className="link" onClick={onQuickAdd} disabled={loading}
              aria-label="Add document" title="Add document"><Icon name="plus" size={16} /></button>
            <button className="link" onClick={onOpenUrl} disabled={loading} aria-label="Open from URL" title="Open from URL"><Icon name="link" size={14} /></button>
            <button className="link" onClick={onSample} disabled={loading} aria-label="Sample document" title="Sample document"><Icon name="file" size={14} /></button>
            <button className="link" onClick={onOpenSettings} aria-label="Settings" title="Settings"><Icon name="settings" size={14} /></button>
            <button className="link" aria-label="Subscription" title="Subscription" onClick={() => setWelcomeView("pay")}>
              <Icon name="subscription" size={14} />
            </button>
          </nav>
        </header>

        <section className="library-hero">
          <div>
            <span className="library-eyebrow">YOUR STUDY DESK</span>
            <h1>Your study overview</h1>
          </div>
          <div className="library-hero-actions">
            <button className="library-create-button" onClick={openCreateCourse}>
              <Icon name="plus" size={16} /> Create course
            </button>
            <button className="library-secondary-button" onClick={() => setWelcomeView("courses")}>
              <Icon name="book" size={16} /> My Course
            </button>
          </div>
        </section>

        {error && <p className="library-error" role="alert">{error}</p>}
        {recentError && <p className="library-error" role="alert">{recentError}</p>}

        <section className="library-analytics" aria-label="Study insights">
          <div className="library-kpi-grid">
            <article className="library-kpi-card">
              <span className="library-kpi-label">{hasReadingSpeed ? "Reading speed · 30 days" : "Reading speed"}</span>
              {hasReadingSpeed ? (
                <>
                  <strong>{insights.readingWpm}<small>wpm</small></strong>
                  <span className="library-kpi-detail"
                    title="Measured from actual words read and focused reading time">
                    {insights.readingWpmPrevious === null
                      ? `Measured from ${insights.readingWpmSessions} ${insights.readingWpmSessions === 1 ? "session" : "sessions"}`
                      : comparePercent(insights.readingWpm!, insights.readingWpmPrevious, "previous 30 days")}
                  </span>
                </>
              ) : <span className="library-kpi-empty" title="Read for at least a minute; speed updates from actual words read.">Collecting speed</span>}
            </article>
            <article className="library-kpi-card">
              <span className="library-kpi-label">{hasStudyTime ? "Study time · 7 days" : "Study time"}</span>
              {hasStudyTime ? (
                <>
                  <strong>{formatDuration(insights.minutesThisWeek)}</strong>
                  <span className="library-kpi-detail">{compareWeeks(insights.minutesThisWeek, insights.minutesLastWeek)}</span>
                </>
              ) : <span className="library-kpi-empty">No data yet</span>}
            </article>
            <article className="library-kpi-card">
              <span className="library-kpi-label">{hasTestAccuracy ? "Test accuracy · 30 days" : "Test accuracy"}</span>
              {hasTestAccuracy ? (
                <>
                  <strong>{insights.testAccuracy}%</strong>
                  <span className="library-kpi-detail">
                    Across {insights.testAttempts} {insights.testAttempts === 1 ? "test" : "tests"} ({insights.quizAttempts} {insights.quizAttempts === 1 ? "quiz" : "quizzes"}, {insights.examAttempts} {insights.examAttempts === 1 ? "exam" : "exams"})
                  </span>
                </>
              ) : <span className="library-kpi-empty">No data yet</span>}
            </article>
            <article className="library-kpi-card">
              <span className="library-kpi-label">{hasConsistency ? "Consistency · 7 days" : "Consistency"}</span>
              {hasConsistency ? (
                <>
                  <strong>{insights.daysThisWeek}<small>active {insights.daysThisWeek === 1 ? "day" : "days"}</small></strong>
                  <span className="library-kpi-detail">{insights.currentStreak ? `${insights.currentStreak}-day current streak` : "No current streak"}</span>
                </>
              ) : <span className="library-kpi-empty">No data yet</span>}
            </article>
          </div>

          <div className="library-insight-layout">
            <section className="library-week-chart" aria-labelledby="weekly-trend-title">
              <div className="library-chart-heading">
                <div>
                  <h3 id="weekly-trend-title">Weekly study trend</h3>
                  {hasStudyTime && <span>Time in reading, quizzes, and card review</span>}
                </div>
                {hasStudyTime
                  ? <strong>{formatDuration(insights.minutesThisWeek)} <small>this week</small></strong>
                  : <strong className="library-chart-empty">No data yet</strong>}
              </div>
              {hasStudyTime && (
                <div className="library-chart" role="img" aria-label={`Study time over the last seven days: ${insights.dailyMinutes
                  .map(day => `${day.label} ${formatDuration(day.minutes)}`).join(", ")}`}>
                  {insights.dailyMinutes.map(day => (
                    <div className="library-chart-day" key={day.label} title={`${day.label}: ${formatDuration(day.minutes)}`}>
                      <div className="library-chart-column">
                        <span style={{ height: maxDailyMinutes ? `${Math.max(6, day.minutes / maxDailyMinutes * 100)}%` : "0%" }} />
                      </div>
                      <small>{day.label}</small>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <aside className={`library-learning-health${totalDueCards ? " needs-review" : ""}`}>
              <span className="library-health-eyebrow">LEARNING HEALTH</span>
              {!hasHealth ? <h3>No data yet</h3> : totalDueCards > 0 ? (
                <>
                  <h3>{totalDueCards} {totalDueCards === 1 ? "review" : "reviews"} ready</h3>
                  <p>Reviewing cards you have already seen helps move them into long-term memory.</p>
                  {firstDueFile && (
                    <button className="library-health-action" onClick={() => onOpenRecent(recentById.get(firstDueFile.id)!)}>
                      Open material to review <Icon name="chevronRight" size={14} />
                    </button>
                  )}
                </>
              ) : insights.testAccuracy !== null && insights.testAccuracy < 70 ? (
                <>
                  <h3>Revisit, then retry</h3>
                  <p>Your recent test accuracy is {insights.testAccuracy}%. Review the source pages you found difficult before taking another test.</p>
                </>
              ) : insights.daysThisWeek > 0 ? (
                <>
                  <h3>Keep your rhythm</h3>
                  <p>You studied on {insights.daysThisWeek} of the last 7 days. A short spaced review tomorrow can help you retain more.</p>
                </>
              ) : null}
            </aside>
          </div>
        </section>


        {recent.length > 0 && (
          <section className="library-recent">
            <div className="library-section-heading">
              <div><h2>Continue reading</h2><span>From where you left off</span></div>
              <button className="link" onClick={() => void forgetAllRecent()}>Clear all</button>
            </div>
            <div className="library-recent-list">
              {recent.slice(0, 4).map(file => (
                <button key={file.id} className="library-recent-row" onClick={() => onOpenRecent(file)}>
                  <Icon name="file" size={15} />
                  <span>{file.name}</span>
                  <small>{file.pages} pages · {formatBytes(file.size)}</small>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="library-activity">
          <div className="library-section-heading">
            <div><h2>Recent activity</h2><span>From your course materials</span></div>
          </div>
          {activities.length ? (
            <div className="library-activity-list">
              {activities.map(activity => (
                <div className="library-activity-row" key={activity.id}>
                  <span className="library-activity-mark"><Icon name={activity.action.startsWith("Quiz") ? "check" :
                    activity.action.startsWith("Flashcard") ? "book" : "file"} size={14} /></span>
                  <div><strong title={activity.title}>{activity.title}</strong><small>{activity.course} · {activity.action}</small></div>
                  <time>{timeAgo(activity.time)}</time>
                </div>
              ))}
            </div>
          ) : (
            <p className="library-activity-empty">Your reading and review activity will appear here.</p>
          )}
        </section>

        <footer className="library-footer">
          <span>studyGuide · Your files stay on this device</span>
          {version && <span>studyGuide {version}{update && <UpdateLine status={update} />}</span>}
        </footer>
        </>
        ) : welcomeView === "courses" ? (
          <section className="library-courses-page" aria-labelledby="my-courses-title"
            onClick={event => {
              const target = event.target as Element;
              if (target.closest(".library-course-card, button, a, input, select, textarea, label, form")) return;
              setExpanded(null);
            }}>
            <div className="library-courses-head">
              <button className="link" onClick={() => setWelcomeView("dashboard")}>← Study desk</button>
              <div>
                <span className="library-eyebrow">YOUR LIBRARY</span>
                <h1 id="my-courses-title">Your course library</h1>
                <span>{courses.length} {courses.length === 1 ? "course" : "courses"}</span>
              </div>
              <button className="library-create-button" onClick={openCreateCourse}>
                <Icon name="plus" size={16} /> Create course
              </button>
            </div>
            {error && <p className="library-error" role="alert">{error}</p>}
            {renderCourses()}
          </section>
        ) : welcomeView === "pay" ? (
          <PayPanel status={payments.status} detail={payments.detail} email={payments.email} reference={payments.reference}
            message={payments.message} busy={payments.busy}
            onPay={(plan, email) => void payments.pay(plan, email)} onRestore={(email, reference) => void payments.restore(email, reference)}
            onRemember={payments.remember} onHistory={() => setWelcomeView("history")}
            onBack={() => setWelcomeView("dashboard")} />
        ) : (
          <PurchaseHistoryPage onBack={() => setWelcomeView("pay")} />
        )}
      </div>
    </div>
  );
}

