import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  EventBus,
  LinkTarget,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
  ScrollMode,
  SpreadMode,
} from "./viewer";
import { AnnotationEditorParamsType, AnnotationEditorType } from "pdfjs-dist";
import { loadPdf, copyPdfPages, thumbnailDataUrl, type PDFDocumentProxy } from "./pdf";
import { contentKey, getRecent, MAX_RECENT_FILE_BYTES, onStoredDataCleared, removeRecent, saveRecent, updateLastPage } from "./recent";
import { readPdfBlob, readPdfResponse } from "./pdfInput";
import { getCourseDocument, saveCourseDocument, saveCourseFile } from "./courseFiles";
import { loadNotes, rememberNotes, saveNotes } from "./presentationNotes";
import { convertPptx } from "./pptx";
import { convertDocx } from "./docx";
import { takeIncomingMobileFile } from "./mobile";
import { filesIn, pickCourseFolder, type FolderNode, type FolderSelection } from "./folderImport";
import { draftChanged, type DraftPage, type PageDraft } from "./organize";
import { FIT_SCALES, readView, writeView, type ReadingView } from "./session";
import { readSetting, writeSetting } from "./preferences";
import { DocumentTabBar } from "./DocumentTabBar";
import { trackTitlebar } from "./titlebar";
import type { DocumentTabs, OpenSource } from "./documentTabs";
import { SearchResults } from "./SearchResults";
import { Icon, type IconName } from "./icons";
import { Welcome } from "./Welcome";
import { PayPanel } from "./components/PayPanel";
import { usePayments } from "./payments/usePayments";
import { Sidebar, type SidebarTab } from "./Sidebar";
import { MarkupController, type Mark, type MarkupState } from "./markup";
import { HighlightMenu, NoteBox, SelectionPopover, useTextSelection, type SelectionInfo } from "./Selection";
import { QuickDiscuss, type QuickPassage, type QuickSavePayload } from "./quickDiscuss";
import { ReadingPlayer } from "./ReadingPlayer";
import { NotesPanel } from "./NotesPanel";
import { notesJson, notesMarkdown } from "./noteExport";
import { findRevealTargets, revealPages } from "./revealText";
import { copyText } from "./clipboard";
import { imageRegions, trackPageImages } from "./nightImages";
import { recognizeScannedPages } from "./pageOcr";
import { scanLanguagesFrom } from "./scanLanguage";
import { ImageMenu, ImageViewer, captureImageTargetSelection, type ImageTarget } from "./ImageViewer";
import { focusedImageDropHandler, imageFiles } from "./imageDropTarget";
import { pageTextFromDocument, surroundingPageText, type ImageSelection } from "./imageSelection";
import { createSavedDiscussion, restoreRange, type SavedDiscussion, type SavedPassage } from "./discussionNotes";
import { MoreMenu, type MoreItem } from "./MoreMenu";
import { IS_MAC, keys } from "./platform";
import { useOutsideClose } from "./useOutsideClose";
import { AiPanel, forgetClearedChats, type AiContext } from "./AiPanel";
import { StudyLibrary } from "./StudyLibrary";
import {
  getStudyActivities,
  recordStudyActivity,
  updateStudyWorkspace,
  type StudyActivity,
  type CourseTreeFile,
  type CourseTreeNode,
  type StudyCourse,
  type StudyDocument,
} from "./study";
import { ZoomMenu } from "./ZoomMenu";
import { PomodoroTimer } from "./PomodoroTimer";
import { SearchBar, type FindResult } from "./SearchBar";
import { AboutDialog, InfoDialog, OpenUrlDialog, PasswordDialog, ShortcutsDialog, parseWebUrl } from "./Dialogs";
import { SignatureDialog } from "./SignatureDialog";
import { SignatureFields } from "./SignatureFields";
import { SignatureSuggestion } from "./SignatureSuggestion";
import { newImageDraft, type ImageDraft } from "./ImagePlacement";
import { ContentEditor, type ContentEditorHandle, type NextSelection } from "./ContentEditor";
import { VersionHistoryPanel } from "./VersionHistoryPanel";
import { saveVersion, type PdfChange } from "./versionHistory";
import { SettingsDialog } from "./SettingsDialog";
import { ChangelogDialog } from "./ChangelogDialog";
import { PrintDialog } from "./PrintDialog";
import type { Release } from "./releaseNotes";
import { detectSignatureTargets, enableSignatureEditing, placeSignature, rememberSignature, uncoveredTargets, type SignatureImage, type SignatureTarget } from "./signatures";
import { documentText } from "./documentText";
import { ReadingProgress } from "./ReadingProgress";
import { DEFAULT_TARGET_WPM, normalizeTargetWpm, pageWordCounts, readingStats, targetMinutes, wordsRemaining } from "./readingTarget";
import { accrueActiveTime, createActiveTimer, markActiveTime } from "./activeTime";
import { keepDrawingPointer } from "./drawing";
import { sourceForFile } from "./openSource";
import { useOcrSearchRefresh } from "./hooks/ocr";
import { OcrSession, copyWithText, savedMessage } from "./lib/ocr";
import { restoreForOpen } from "./lib/ocr/session/restore";
import { finishTextOnClickAway } from "./textEditing";
import { drawShapes, type Shape } from "./shapes";
import { enableWheelPaging } from "./wheelPaging";
import { LinkHistory, type HistoryState } from "./linkHistory";

type Tool = "select" | "highlight" | "ink" | "freetext";

const TOOL_MODES: Record<Tool, number> = {
  select: AnnotationEditorType.NONE,
  highlight: AnnotationEditorType.HIGHLIGHT,
  ink: AnnotationEditorType.INK,
  freetext: AnnotationEditorType.FREETEXT,
};

const TOOLS: { id: Tool; icon: IconName; label: string; key: string }[] = [
  { id: "select", icon: "cursor", label: "Select", key: "V" },
  { id: "highlight", icon: "palette", label: "Highlight", key: "H" },
  { id: "ink", icon: "pen", label: "Draw", key: "D" },
  { id: "freetext", icon: "text", label: "Text", key: "T" },
];

function PhoneToolsDock({ tools, tool, contentEditing, open, onOpenChange, onTool, onSign, onEdit }: {
  tools: typeof TOOLS;
  tool: Tool;
  contentEditing: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTool: (tool: Tool) => void;
  onSign: () => void;
  onEdit: () => void;
}) {
  const clampPosition = (x: number, y: number) => {
    const minX = 0;
    const maxX = Math.max(minX, window.innerWidth - 52);
    const minY = 0;
    const maxY = Math.max(minY, window.innerHeight - 52);
    return { x: Math.min(Math.max(minX, x), maxX), y: Math.min(Math.max(minY, y), maxY) };
  };
  const positionRef = useRef({ x: 0, y: 0 });
  const [position, setPosition] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("studyguide:phone-tools-position") ?? "null");
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        const initial = clampPosition(saved.x, saved.y);
        positionRef.current = initial;
        return initial;
      }
    } catch {}
    const initial = clampPosition(window.innerWidth - 52, window.innerHeight / 2 - 26);
    positionRef.current = initial;
    return initial;
  });
  const movePosition = (x: number, y: number) => {
    const next = clampPosition(x, y);
    positionRef.current = next;
    setPosition(next);
  };
  const drag = useRef<{ pointerId: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const cleanupDrag = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const dockRef = useRef<HTMLDivElement>(null);
  useOutsideClose(dockRef, open, () => onOpenChange(false));
  useEffect(() => () => cleanupDrag.current?.(), []);
  const items = [
    ...tools.map(entry => ({
      icon: entry.icon,
      label: entry.label,
      active: !contentEditing && tool === entry.id,
      select: () => onTool(entry.id),
    })),
    { icon: "signature" as IconName, label: "Sign", active: false, select: onSign },
    { icon: "edit" as IconName, label: contentEditing ? "Exit edit mode" : "Edit mode", active: contentEditing, select: onEdit },
  ];
  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: positionRef.current.x,
      top: positionRef.current.y,
      moved: false,
    };
    drag.current = current;
    suppressClick.current = false;
    if (event.cancelable) event.preventDefault();
    const onMove = (moveEvent: PointerEvent) => {
      if (!drag.current || moveEvent.pointerId !== current.pointerId) return;
      const dx = moveEvent.clientX - current.x;
      const dy = moveEvent.clientY - current.y;
      if (!current.moved && Math.hypot(dx, dy) < 5) return;
      current.moved = true;
      if (moveEvent.cancelable) moveEvent.preventDefault();
      movePosition(current.left + dx, current.top + dy);
    };
    const onEnd = (endEvent: PointerEvent) => {
      if (!drag.current || endEvent.pointerId !== current.pointerId) return;
      cleanupDrag.current?.();
      cleanupDrag.current = null;
      const moved = current.moved;
      drag.current = null;
      suppressClick.current = true;
      if (moved) {
        localStorage.setItem("studyguide:phone-tools-position", JSON.stringify(positionRef.current));
      } else {
        onOpenChange(!open);
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
    cleanupDrag.current = cleanup;
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };
  const panelSide = position.x > window.innerWidth / 2 ? "side-left" : "side-right";
  return (
    <div ref={dockRef} className={`phone-tools-dock${open ? " open" : ""}`} style={{ left: position.x, top: position.y }}>
      <button
        className="phone-tools-handle"
        type="button"
        aria-label={open ? "Close editing tools" : "Open editing tools"}
        aria-expanded={open}
        onPointerDown={onPointerDown}
        onClick={() => {
          if (suppressClick.current) { suppressClick.current = false; return; }
          onOpenChange(!open);
        }}
      >
        <Icon name={open ? "close" : "palette"} size={18} />
      </button>
      {open && (
        <div className={`phone-tools-panel ${panelSide}`} role="toolbar" aria-label="Editing tools">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              className={`phone-tools-row${item.active ? " on" : ""}`}
              aria-pressed={item.active}
              onClick={() => { item.select(); onOpenChange(false); }}
            >
              <span className="phone-tools-row-icon"><Icon name={item.icon} size={16} /></span>
              <span className="phone-tools-row-label">{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const HIGHLIGHTS = [
  { name: "Yellow", hex: "#FFD84D" },
  { name: "Green", hex: "#5EDC9A" },
  { name: "Blue", hex: "#6CB8FF" },
  { name: "Pink", hex: "#FF8FC7" },
  { name: "Red", hex: "#FF5A4E" },
];

const INKS = [
  { name: "Black", hex: "#1C1B19" },
  { name: "Red", hex: "#E5533D" },
  { name: "Blue", hex: "#2F6FED" },
  { name: "Green", hex: "#1F9D55" },
  { name: "Purple", hex: "#8B5CF6" },
];

const PALETTE: Partial<Record<Tool, typeof INKS>> = { highlight: HIGHLIGHTS, ink: INKS, freetext: INKS };

const COLOR_PARAM: Partial<Record<Tool, number>> = {
  highlight: AnnotationEditorParamsType.HIGHLIGHT_COLOR,
  ink: AnnotationEditorParamsType.INK_COLOR,
  freetext: AnnotationEditorParamsType.FREETEXT_COLOR,
};

interface OpenDoc {
  /** Full content identity for Recent, reading position, annotations and chat. */
  id: string;
  name: string;
  /** The file's size; its bytes live in pdf.js's worker (pdf.getData()) rather than in a second copy here. */
  size: number;
  pdf: PDFDocumentProxy;
  markupReady: Promise<void>;
  /** Used only in memory when reopening an annotated snapshot for organizing pages. */
  password?: string;
  /** Original library entry while content edits are held in memory. */
  sourceId?: string;
  /** Writable path registered by the shell when the original file was opened. */
  sourcePathToken?: string;
  /** A content revision whose edits have already been written back to the original file. */
  savedRevision?: boolean;
  historyAllowed: boolean;
  edits?: { original?: Blob; changes: PdfChange[] };
}

/** The open document's pages that reach a copy of `pages`, zero-based like pdf.js's pageIndex. */
const keptIndexes = (pages: DraftPage[]) => new Set(pages.filter(p => !p.source).map(p => p.page - 1));

function changesForCopy(doc: OpenDoc, annotated: boolean, pages?: DraftPage[]) {
  const changes = [...(doc.edits?.changes ?? [])];
  if (annotated && !changes.some(change => change.kind === "annotations")) changes.push({ kind: "annotations" });
  if (pages) {
    const order = pages.filter(p => !p.source).map(p => p.page);
    const inserted = pages.filter(p => p.source).length;
    const rotated = pages.filter(p => !p.source && p.rotation).map(p => p.page);
    const kept = new Set(order);
    const deleted = Array.from({ length: doc.pdf.numPages }, (_, i) => i + 1).filter(n => !kept.has(n));
    changes.push({ kind: "pages", order, ...(inserted && { inserted }), ...(rotated.length && { rotated }), ...deleted.length && { deleted } });
  }
  return changes;
}

interface Pending {
  name: string;
  data: Uint8Array;
  error?: string;
}

// Blob copies the bytes itself, so no copy is made here. (The cast: BlobPart rules out views over a
// SharedArrayBuffer, which pdf.js never hands out, but its types don't say so.)
const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" });

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function App({ tabs, tabKey, upgradeNotes }: { tabs: DocumentTabs; tabKey: number; upgradeNotes: Release[] }) {
  const headerRef = useRef<HTMLElement>(null);
  const payments = usePayments();
  const active = useSyncExternalStore(tabs.subscribe, () => tabs.active === tabKey);
  const activeDocumentTab = useSyncExternalStore(tabs.subscribe, () => tabs.all.some(tab => tab.key === tabs.active && !!tab.name));
  const multipleTabs = useSyncExternalStore(tabs.subscribe, () => {
    const documents = tabs.all.filter(tab => tab.name).length;
    const libraryVisible = !tabs.all.some(tab => tab.key === tabs.active && !!tab.name);
    return documents > 1 || (documents > 0 && libraryVisible);
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<PDFViewer | null>(null);
  const busRef = useRef<EventBus | null>(null);
  const linkRef = useRef<PDFLinkService | null>(null);
  const navigationRef = useRef<LinkHistory | null>(null);
  const [navigation, setNavigation] = useState<HistoryState>({ back: false, forward: false });
  const [backHint, setBackHint] = useState<string | null>(null);
  const backHintButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!backHint) return;
    const timer = window.setTimeout(() => {
      if (document.activeElement !== backHintButton.current) setBackHint(null);
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [backHint]);
  const findRef = useRef<PDFFindController | null>(null);
  const restoreRef = useRef<ReadingView | null>(null);
  const restoringRef = useRef(false);
  const preferencesRef = useRef({ sidebar: true, spread: false });
  const opening = useRef<AbortController | null>(null);
  const lastPageRef = useRef<number>(1);
  const docRef = useRef<OpenDoc | null>(null);
  const markupRef = useRef<MarkupController | null>(null);
  const [chatGeneration, setChatGeneration] = useState(0);
  const [notesGeneration, setNotesGeneration] = useState(0);
  useEffect(() => {
    const reveal = (event: Event) => {
      const { page, text } = (event as CustomEvent<{ page: number; text: string }>).detail;
      const needle = String(text || "").trim().toLowerCase();
      const pages = revealPages(needle, page);
      const highlight = (allowFallback: boolean) => {
        const highlighted = findRevealTargets(pages, needle);
        if (!highlighted.length) return false;
        const pending = highlighted.some(node => node.classList.contains("page") && !node.querySelector(".textLayer span"));
        if (pending && !allowFallback) return false;
        highlighted.forEach(node => node.classList.add(node.classList.contains("page") ? "studyguide-reveal-page" : "studyguide-reveal"));
        highlighted[0]?.scrollIntoView({ block: "center", inline: "nearest" });
        window.setTimeout(() => highlighted.forEach(node => node.classList.remove("studyguide-reveal", "studyguide-reveal-page")), 2400);
        return true;
      };
      if (highlight(false)) return;
      let elapsed = 0;
      const timer = window.setInterval(() => {
        elapsed += 120;
        if (highlight(elapsed >= 2400) || elapsed >= 2400) window.clearInterval(timer);
      }, 120);
    };
    window.addEventListener("studyguide:reveal-text", reveal);
    return () => window.removeEventListener("studyguide:reveal-text", reveal);
  }, []);
  useEffect(() => onStoredDataCleared((category, generation) => {
    if (category === "ai") {
      forgetClearedChats(generation);
      setChatGeneration(current => Math.max(current, generation));
    } else if (category === "notes") {
      markupRef.current?.clearSaved(generation);
      if (persistRef.current) {
        setNotesGeneration(current => Math.max(current, generation));
        setNoteBox(null);
      }
    }
  }), []);
  const persistRef = useRef(false);
  const ocrRef = useRef<OcrSession | null>(null);
  const pageOcrRef = useRef<{ retry(): void } | null>(null);
  const dirtyRef = useRef(false);
  const exporting = useRef<PDFDocumentProxy | null>(null);
  const savingCopy = useRef(false);

  const [doc, setDoc] = useState<OpenDoc | null>(null);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const readingPages = useRef(new Set<number>());
  const [studyActivities, setStudyActivities] = useState<StudyActivity[]>([]);
  const [pageWords, setPageWords] = useState<number[]>([]);
  const pageWordsRef = useRef<number[]>([]);
  pageWordsRef.current = pageWords;
  const [targetWpm, setTargetWpm] = useState(() => normalizeTargetWpm(readSetting("studyguide:target-wpm") ?? DEFAULT_TARGET_WPM));
  const [textStatus, setTextStatus] = useState<string | null>(null);
  const [scanLanguages, setScanLanguages] = useState(() => scanLanguagesFrom(readSetting("studyguide:scan-language")));
  const [pageInput, setPageInput] = useState("1");
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1);
  const [wheelPaging, setWheelPaging] = useState(() => readSetting("studyguide:wheel-paging") === "1");
  const wheelPagingRef = useRef(wheelPaging);
  wheelPagingRef.current = wheelPaging;
  const [rotation, setRotation] = useState(0);
  const [sidebar, setSidebar] = useState(() => readSetting("studyguide:sidebar") !== "0" && window.innerWidth > 760);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const value = Number(readSetting("studyguide:sidebar-width"));
    return Number.isFinite(value) && value > 0 ? Math.min(480, Math.max(210, value)) : 264;
  });
  const [aiWidth, setAiWidth] = useState(() => {
    const value = Number(readSetting("studyguide:ai-width"));
    return Number.isFinite(value) && value > 0 ? Math.min(720, Math.max(300, value)) : 380;
  });
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [nativePhone] = useState(() => document.documentElement.classList.contains("phone"));
  const phone = nativePhone || (!/Electron/.test(navigator.userAgent) && windowWidth <= 760);
  const [phoneToolsOpen, setPhoneToolsOpen] = useState(false);
  const [pinchZoom, setPinchZoom] = useState<number | null>(null);
  const pinchZoomTimer = useRef(0);
  useEffect(() => {
    document.documentElement.classList.toggle("phone", phone);
  }, [phone]);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const effectiveSidebarWidth = phone
    ? Math.round(windowWidth * 0.8)
    : Math.min(sidebarWidth, Math.min(480, Math.max(210, Math.round(windowWidth * 0.3))));
  const effectiveAiWidth = Math.min(aiWidth, Math.min(720, Math.max(300, windowWidth - effectiveSidebarWidth - 480)));
  const [searchOpen, setSearchOpen] = useState(false);
  const [find, setFind] = useState<FindResult>({ current: 0, total: 0, state: null });
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || "midnight");
  const [spread, setSpread] = useState(() => readSetting("studyguide:spread") === "1");
  const spreadRef = useRef(spread);
  spreadRef.current = spread;
  const [night, setNight] = useState(() => readSetting("studyguide:night") === "1");
  const [tool, setTool] = useState<Tool>("select");
  const [drawTool, setDrawTool] = useState<"Pen" | Shape>("Pen");
  const [colors, setColors] = useState<Partial<Record<Tool, string>>>({
    highlight: HIGHLIGHTS[0].hex,
    ink: INKS[0].hex,
    freetext: INKS[0].hex,
  });
  const colorsRef = useRef(colors);
  colorsRef.current = colors;
  const pageRef = useRef(1);
  const [dirty, setDirty] = useState(false);
  const editRevision = useRef(0);
  const markDirty = useCallback(() => { editRevision.current++; setDirty(true); }, []);
  const [contentEditing, setContentEditing] = useState(false);
  const contentEditingRef = useRef(false);
  contentEditingRef.current = contentEditing;
  const contentRef = useRef<ContentEditorHandle>(null);
  const imageFile = useRef<HTMLInputElement>(null);
  const imageLoad = useRef(0);
  const [imageDraft, setImageDraft] = useState<ImageDraft | null>(null);
  const nextSelection = useRef<NextSelection | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [pageDraft, setPageDraft] = useState<PageDraft | null>(null);
  const insertedPdfs = useRef(new Set<PDFDocumentProxy>());
  useEffect(() => {
    const owned = insertedPdfs.current;
    if (!owned.size) return;
    const retained = new Set<PDFDocumentProxy>();
    if (pageDraft) {
      for (const pages of [pageDraft.pages, ...pageDraft.undo, ...pageDraft.redo]) {
        for (const page of pages) if (page.source) retained.add(page.source.pdf);
      }
    }
    for (const pdf of owned) {
      if (retained.has(pdf)) continue;
      owned.delete(pdf);
      void pdf.loadingTask.destroy().catch(() => {});
    }
  }, [pageDraft]);
  useEffect(() => {
    const owned = insertedPdfs.current;
    return () => {
      for (const pdf of owned) void pdf.loadingTask.destroy().catch(() => {});
      owned.clear();
    };
  }, []);
  const organized = pageDraft && doc && draftChanged(pageDraft, doc.pdf.numPages) ? pageDraft.pages : undefined;
  const keptOrganized = useMemo(() => organized && keptIndexes(organized), [organized]);
  const unsaved = (!!doc?.sourceId && !doc.savedRevision) || dirty || editorDirty || (!!organized && !pageDraft?.copy);
  const [focus, setFocus] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [printCopy, setPrintCopy] = useState<{ pdf: PDFDocumentProxy; bytes: Uint8Array; page: number; name: string } | null>(null);
  const preparingPrint = useRef(false);
  useEffect(() => () => { if (printCopy) void printCopy.pdf.loadingTask.destroy(); }, [printCopy]);
  const [dialog, setDialog] = useState<"info" | "shortcuts" | "about" | "url" | "settings" | "ai-settings" | "changelog" | "upgrade" | null>(
    upgradeNotes.length ? "upgrade" : null);
  const [settingsSection, setSettingsSection] = useState<"General" | "Ask AI" | "Pomodoro">("General");
  // A pasted or dropped link waits in Open from URL, so the user sees where it goes before studyGuide contacts it.
  const [linkDraft, setLinkDraft] = useState("");
  const [urlCourseId, setUrlCourseId] = useState<string | undefined>();
  const openUrlDialog = (link = "", courseId?: string) => {
    setLinkDraft(link);
    setUrlCourseId(courseId);
    setDialog("url");
  };
  const openCourseLink = (url: string, courseId: string) => {
    let name = url;
    try { name = new URL(url).hostname; } catch {}
    tabs.open([{ kind: "url", name, url, courseId }]);
  };
  const [pending, setPending] = useState<Pending | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [signing, setSigning] = useState<{ page: number; field?: SignatureTarget } | null>(null);
  const placingSignature = useRef(false);
  const [pendingStamp, setPendingStamp] = useState<{ pdf: PDFDocumentProxy; index: number; previous: number[][] } | null>(null);
  // PDF.js exposes the editor before its image is ready for undo. Keep the field in place until insertion completes.
  const stampRects = (index: number) => pendingStamp && pendingStamp.pdf === doc?.pdf && pendingStamp.index === index
    ? pendingStamp.previous : markupRef.current?.stampRects(index) ?? [];
  const [detection, setDetection] = useState<{ pdf: PDFDocumentProxy; page: number; targets: SignatureTarget[] } | null>(null);
  const signatureTargets = detection?.targets.length && detection.pdf === doc?.pdf && detection.page === page
    ? uncoveredTargets(detection.targets, stampRects(page - 1)) : [];
  const [dismissedSignaturePages, setDismissedSignaturePages] = useState<number[]>([]);
  const [markup, setMarkup] = useState<MarkupState>({ marks: [], note: "", noteHtml: "", bookmarkedPages: null, discussions: {}, standaloneNotes: [], noteImages: {} });
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("pages");
  const [studyCourse, setStudyCourse] = useState<StudyCourse | null>(null);
  const [noteBox, setNoteBox] = useState<{ markId: string; anchor: { x: number; top: number; bottom: number }; quote: string; initial: string } | null>(null);
  const [stageWidth, setStageWidth] = useState(800);
  const [stageHeight, setStageHeight] = useState(600);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [pinned, setPinned] = useState<SelectionInfo | null>(null);
  const [highlightMenu, setHighlightMenu] = useState<{ id: string; rect: { left: number; top: number; right: number; bottom: number } } | null>(null);
  const [imageMenu, setImageMenu] = useState<{ target: ImageTarget; x: number; y: number } | null>(null);
  const [imageView, setImageView] = useState<ImageTarget | null>(null);
  const [imageAssistant, setImageAssistant] = useState<QuickPassage | null>(null);
  const [imageAskAttachment, setImageAskAttachment] = useState<{ dataUrl: string; page: number; nonce: string } | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [aiContext, setAiContext] = useState<AiContext | null>(null);
  const [ocr, setOcr] = useState<OcrSession | null>(null);
  const [ocrVersion, setOcrVersion] = useState(0);
  const [ocrPhase, setOcrPhase] = useState<"running" | "done">("done");

  useEffect(() => {
    let cancelled = false;
    setStudyActivities([]);
    if (!doc) return;
    void getStudyActivities()
      .then(activities => { if (!cancelled) setStudyActivities(activities); })
      .catch(() => { if (!cancelled) setError("Couldn't load reading analytics. Reopen the document and try again."); });
    return () => { cancelled = true; };
  }, [doc?.id]);

  useEffect(() => {
    let cancelled = false;
    setPageWords([]);
    if (!doc) return;
    void documentText(doc.pdf).then(({ text }) => {
      if (!cancelled) setPageWords(pageWordCounts(text, doc.pdf.numPages));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [doc?.id, ocrVersion]);

  useLayoutEffect(() => {
    if (active && window.studyGuideDesktop && !focus && !dialog && !signing && !pending && !imageView) {
      return trackTitlebar(headerRef.current!);
    }
  }, [active, doc, focus, dialog, signing, pending, imageView]);

  useEffect(() => {
    if (!doc || !active || aiOpen || !persistRef.current) return;
    const activeTimer = createActiveTimer(Date.now());
    let durationMs = 0;
    let currentPage = pageRef.current;
    const seenPages = new Set<number>();
    let pagesSinceFlush = new Set<number>();
    const pageMs = new Map<number, number>();
    let pageMsSinceFlush = new Map<number, number>();

    const bump = () => markActiveTime(activeTimer, Date.now());
    const accountTime = () => {
      const now = Date.now();
      const active = document.visibilityState === "visible" && document.hasFocus();
      const added = accrueActiveTime(activeTimer, now, active);
      if (pageRef.current !== currentPage) {
        currentPage = pageRef.current;
        markActiveTime(activeTimer, now);
      }
      if (!added) return;
      durationMs += added;
      const page = currentPage;
      const cumulative = (pageMs.get(page) ?? 0) + added;
      pageMs.set(page, cumulative);
      pageMsSinceFlush.set(page, (pageMsSinceFlush.get(page) ?? 0) + added);
      if (cumulative >= 15_000 && !seenPages.has(page)) {
        seenPages.add(page);
        pagesSinceFlush.add(page);
      }
    };
    const saveSegment = () => {
      if (durationMs < 15_000) return;
      const savedDuration = durationMs;
      const words = pageWordsRef.current;
      const newPages = [...pagesSinceFlush];
      const wordsRead = newPages.reduce((sum, page) => sum + (words[page - 1] ?? 0), 0);
      const readingMs = [...seenPages].reduce((sum, page) =>
        sum + ((words[page - 1] ?? 0) > 0 ? pageMsSinceFlush.get(page) ?? 0 : 0), 0);
      durationMs = 0;
      pagesSinceFlush = new Set<number>();
      pageMsSinceFlush = new Map<number, number>();
      void recordStudyActivity({
        kind: "reading",
        docId: doc.id,
        at: Date.now(),
        durationMs: savedDuration,
        pages: newPages.length,
        pageNumbers: newPages,
        wordsRead,
        readingMs,
      }).then(() => getStudyActivities())
        .then(activities => setStudyActivities(activities))
        .catch(() => setError("Couldn't save reading activity. Check available storage and try again."));
    };
    const tick = () => {
      accountTime();
      if (durationMs >= 60_000) saveSegment();
    };
    const onVisibilityChange = () => {
      accountTime();
      if (document.visibilityState === "hidden") saveSegment();
      else bump();
    };
    const onFocus = () => bump();
    const container = containerRef.current;
    const interval = window.setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", tick);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pointerdown", bump, { passive: true });
    window.addEventListener("pointermove", bump, { passive: true });
    window.addEventListener("keydown", bump);
    window.addEventListener("wheel", bump, { passive: true });
    window.addEventListener("touchstart", bump, { passive: true });
    window.addEventListener("scroll", bump, { passive: true, capture: true });
    container?.addEventListener("scroll", bump, { passive: true });
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", tick);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("pointermove", bump);
      window.removeEventListener("keydown", bump);
      window.removeEventListener("wheel", bump);
      window.removeEventListener("touchstart", bump);
      window.removeEventListener("scroll", bump, { capture: true } as EventListenerOptions);
      container?.removeEventListener("scroll", bump);
      accountTime();
      saveSegment();
    };
  }, [doc?.id, active, aiOpen]);

  useEffect(() => { setSigning(current => current?.field ? current : null); }, [page]);
  useEffect(() => {
    if (!doc || contentEditing) return;
    let cancelled = false;
    const bus = busRef.current;
    const refresh = () => {
      void detectSignatureTargets(doc.pdf, page).then(targets => {
        if (!cancelled) setDetection({ pdf: doc.pdf, page, targets });
      }).catch(() => {});
    };
    // Undo and redo change stamp coverage without changing the PDF page or the saved notes.
    const timer = setTimeout(refresh, 350);
    bus?.on("editingaction", refresh);
    bus?.on("editingstateschanged", refresh);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      bus?.off("editingaction", refresh);
      bus?.off("editingstateschanged", refresh);
    };
  }, [doc, page, contentEditing]);
  useEffect(() => { setSigning(null); setDismissedSignaturePages([]); setDetection(null); }, [doc]);

  docRef.current = doc;
  preferencesRef.current = { sidebar, spread };

  useLayoutEffect(() => tabs.markDirty(tabKey, unsaved), [tabs, tabKey, unsaved]);
  useEffect(() => { window.dispatchEvent(new Event("studyguide:tab-visibility")); }, [active]);

  const toastTimer = useRef(0);
  const flash = useCallback((msg: string, ms = 2200) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), ms);
  }, []);

  // ── Viewer bootstrap ────────────────────────────────────────────────
  useEffect(() => {
    const container = containerRef.current!;
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
    const findController = new PDFFindController({ eventBus, linkService });
    findRef.current = findController;
    const viewer = new PDFViewer({
      container,
      viewer: innerRef.current!,
      eventBus,
      linkService,
      findController,
      annotationEditorMode: AnnotationEditorType.NONE,
      annotationEditorHighlightColors: HIGHLIGHTS.map((c) => `${c.name.toLowerCase()}=${c.hex}`).join(","),
      // Records where images are drawn (used to keep them true to color in night reading). The huge
      // minimum size turns off pdf.js's own right-click image targets, which studyGuide doesn't use.
      imagesRightClickMinSize: 1e9,
    });
    trackPageImages(eventBus);
    const stopDrawingPointer = keepDrawingPointer(container);
    const stopTextClickAway = finishTextOnClickAway(container, viewer, eventBus);
    const stopSignatureEditing = enableSignatureEditing(container, viewer, eventBus, {
      isBusy: () => placingSignature.current,
      isContentEditing: () => contentEditingRef.current,
      onSelectStart: () => { setHighlightMenu(null); setImageMenu(null); setPinned(null); },
      onStampChanged: markDirty,
    });
    linkService.setViewer(viewer);
    const history = new LinkHistory(viewer, (state, followed) => {
      setNavigation(state);
      if (followed && tabs.active === tabKey && tabs.takeLinkHint()) {
        setBackHint(followed.from === followed.to ? "Back to previous spot" : `Back to page ${followed.from}`);
      } else setBackHint(null);
    });
    linkService.setHistory(history);
    navigationRef.current = history;
    viewerRef.current = viewer;
    markupRef.current = new MarkupController(eventBus, viewer, setMarkup);
    busRef.current = eventBus;
    linkRef.current = linkService;

    eventBus.on("pagesinit", () => {
      restoringRef.current = true;
      const saved = restoreRef.current;
      if (wheelPagingRef.current) viewer.scrollMode = ScrollMode.PAGE;
      viewer.spreadMode = (saved?.spread ?? spreadRef.current) ? SpreadMode.ODD : SpreadMode.NONE;
      viewer.pagesRotation = saved?.rotation ?? 0;
      const savedScale = saved?.scale;
      viewer.currentScaleValue = savedScale && savedScale !== "auto" ? savedScale : window.innerWidth < 900 ? "page-width" : "auto";
      const restoredPage = Math.min(lastPageRef.current, viewer.pagesCount);
      viewer.currentPageNumber = restoredPage;
      if (saved && Number.isFinite(saved.top) && Number.isFinite(saved.left)) {
        viewer.scrollPageIntoView({ pageNumber: restoredPage, destArray: [null, { name: "XYZ" }, saved.left, saved.top, null] });
      }
      restoringRef.current = false;
    });
    eventBus.on("updateviewarea", ({ location }: { location: { pageNumber: number; top: number; left: number } }) => {
      const current = docRef.current;
      if (!current || restoringRef.current) return;
      writeView(current.id, { page: location.pageNumber, scale: viewer.currentScaleValue,
        rotation: viewer.pagesRotation, ...preferencesRef.current, top: location.top, left: location.left });
    });
    eventBus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      pageRef.current = pageNumber;
      setPage(pageNumber);
      setPageInput(String(pageNumber));
    });
    eventBus.on("scalechanging", ({ scale }: { scale: number }) => setScale(scale));
    eventBus.on("rotationchanging", ({ pagesRotation }: { pagesRotation: number }) => setRotation(pagesRotation));
    eventBus.on("updatefindmatchescount", ({ matchesCount }: { matchesCount: { current: number; total: number } }) =>
      setFind((f) => ({ ...f, ...matchesCount })),
    );
    eventBus.on(
      "updatefindcontrolstate",
      ({ state, matchesCount }: { state: number; matchesCount: { current: number; total: number } }) =>
        setFind({ ...matchesCount, state }),
    );
    eventBus.on("annotationeditormodechanged", ({ mode }: { mode: number }) => {
      // One-click highlights pass through highlight mode; the reader stays in Select.
      if (markupRef.current?.quickHighlighting) return;
      const entry = Object.entries(TOOL_MODES).find(([, m]) => m === mode);
      const next = entry ? (entry[0] as Tool) : "select";
      setTool(next);
      // Apply the remembered colour once the editor layer for this mode is live.
      const param = COLOR_PARAM[next];
      const value = colorsRef.current[next];
      if (param && value) eventBus.dispatch("switchannotationeditorparams", { source: null, type: param, value });
    });

    // Ctrl/⌘ + wheel or trackpad pinch zooms around the cursor.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!viewer.pdfDocument) return;
      viewer.updateScale({
        drawingDelay: 300,
        scaleFactor: Math.exp(-e.deltaY / 300),
        origin: [e.clientX, e.clientY],
      });
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    const pinch = { distance: 0, scale: 1 };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !viewer.pdfDocument) return;
      e.preventDefault();
      const [a, b] = [e.touches[0], e.touches[1]];
      pinch.distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      pinch.scale = viewer.currentScale;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || !pinch.distance || !viewer.pdfDocument) return;
      e.preventDefault();
      const [a, b] = [e.touches[0], e.touches[1]];
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const factor = distance / pinch.distance;
      pinch.distance = distance;
      pinch.scale *= factor;
      viewer.updateScale({
        drawingDelay: 60,
        scaleFactor: factor,
        origin: [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2],
      });
      setPinchZoom(Math.round(pinch.scale * 100));
      window.clearTimeout(pinchZoomTimer.current);
      pinchZoomTimer.current = window.setTimeout(() => setPinchZoom(null), 700);
    };
    const onTouchEnd = (e: TouchEvent) => { if (e.touches.length < 2) pinch.distance = 0; };
    container.addEventListener("touchstart", onTouchStart, { passive: false });
    container.addEventListener("touchmove", onTouchMove, { passive: false });
    container.addEventListener("touchend", onTouchEnd);
    container.addEventListener("touchcancel", onTouchEnd);
    return () => {
      stopSignatureEditing(); stopTextClickAway(); stopDrawingPointer();
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("touchstart", onTouchStart);
      container.removeEventListener("touchmove", onTouchMove);
      container.removeEventListener("touchend", onTouchEnd);
      container.removeEventListener("touchcancel", onTouchEnd);
      window.clearTimeout(pinchZoomTimer.current);
    };
  }, [tabs, tabKey]);

  useEffect(() => {
    const viewer = viewerRef.current!, bus = busRef.current!;
    const events = new AbortController();
    let stop: (() => void) | undefined;
    let generation = 0;
    const end = () => { generation++; stop?.(); stop = undefined; pageOcrRef.current = null; };
    const start = async () => {
      end();
      const current = generation;
      const pdf = viewer.pdfDocument;
      const session = ocrRef.current;
      if (!pdf || !session || session.pdf !== pdf) return;
      await session.setLanguages(scanLanguages);
      if (events.signal.aborted || current !== generation || viewer.pdfDocument !== pdf) return;
      for (const view of viewer.getCachedPageViews()) {
        view.reset({ keepAnnotationLayer: true, keepAnnotationEditorLayer: true, keepCanvasWrapper: true });
      }
      viewer.update();
      const recognition = recognizeScannedPages(bus, viewer, scanLanguages, setTextStatus, setOcrPhase);
      pageOcrRef.current = recognition;
      stop = recognition.stop;
    };
    bus.on("pagesinit", start, { signal: events.signal });
    bus.on("pagesdestroy", end, { signal: events.signal });
    if (viewer.pagesCount) start();
    return () => { events.abort(); end(); };
  }, [scanLanguages]);

  useEffect(() => {
    const viewer = viewerRef.current!;
    if (viewer.pagesCount) viewer.scrollMode = wheelPaging ? ScrollMode.PAGE : ScrollMode.VERTICAL;
    if (wheelPaging) return enableWheelPaging(containerRef.current!, viewer);
  }, [wheelPaging, doc]);

  // ── Opening documents ───────────────────────────────────────────────
  const beginOpen = useCallback(() => {
    opening.current?.abort();
    opening.current = new AbortController();
    setPending(null);
    setToast(null);
    return opening.current.signal;
  }, []);

  const openBytes = useCallback(
    async (name: string, data: Uint8Array, password?: string, signal = beginOpen(), initialPage?: number,
      edit?: { doc: OpenDoc; change: PdfChange }, exported?: OpenDoc, exportedPages?: DraftPage[], notes?: SlideNote[], pathToken?: string) => {
      const revision = edit?.doc;
      const viewer = viewerRef.current!;
      setLoading(true);
      setError(null);
      let unattached: PDFDocumentProxy | undefined;
      try {
        const pdf = await loadPdf(data, signal, password);
        unattached = pdf;
        const id = await contentKey(data);
        const activeNotes = notes?.length ? notes : await loadNotes(id);
        if (activeNotes.length) { rememberNotes(pdf, activeNotes); if (notes?.length) void saveNotes(id, activeNotes); }
        signal.throwIfAborted();
        const existing = revision ? undefined : await getRecent(id);
        const historyAllowed = !password && data.byteLength <= MAX_RECENT_FILE_BYTES && (revision ? revision.historyAllowed :
          await pdf.getMetadata().then(({ info }) => !(info as { EncryptFilterName?: string }).EncryptFilterName).catch(() => false));
        const edits = edit && { original: edit.doc.edits?.original ?? (historyAllowed ? pdfBlob(await edit.doc.pdf.getData()) : undefined),
          changes: [...changesForCopy(edit.doc, edit.doc.pdf.annotationStorage.size > 0), edit.change] };
        signal.throwIfAborted();
        const previous = revision ?? exported;
        if (previous && docRef.current !== previous) return false;
        if (!revision && !tabs.opened(tabKey, id, name)) return false;
        const saved = previous ? readView(previous.id) ?? { page: pageRef.current, scale: viewer.currentScaleValue,
          rotation: viewer.pagesRotation, ...preferencesRef.current } : readView(id);
        restoreRef.current = initialPage && !previous ? null : saved;
        lastPageRef.current = Math.min(initialPage ?? saved?.page ?? existing?.lastPage ?? 1, pdf.numPages);
        pageRef.current = lastPageRef.current;
        if (saved) {
          setSidebar(saved.sidebar);
          setSpread(saved.spread);
          spreadRef.current = saved.spread;
          preferencesRef.current = { sidebar: saved.sidebar, spread: saved.spread };
        }

        // Recognized text for scans plugs into pdf.js page by page; it must be in place before the viewer asks for text.
        // Password-protected documents keep theirs in memory only, like everything else studyGuide doesn't store for them.
        const session = new OcrSession(pdf, password ? null : id, scanLanguages);
        await restoreForOpen(session, signal);
        ocrRef.current?.destroy();
        ocrRef.current = session;
        setOcr(session);

        const prev = docRef.current;
        // Password-protected documents aren't stored by studyGuide (same rule as Recent).
        const reading = previous ? markupRef.current!.state : undefined;
        if (reading?.bookmarkedPages && exportedPages) {
          const bookmarks = new Set(reading.bookmarkedPages);
          reading.bookmarkedPages = exportedPages.flatMap((p, i) => !p.source && bookmarks.has(p.page) ? [i + 1] : []);
        }
        persistRef.current = !password && !revision;
        const markupReady = markupRef.current!.load(id, persistRef.current, reading);
        const next: OpenDoc = { id, name, size: data.byteLength, pdf, password, markupReady,
          sourceId: revision?.sourceId ?? revision?.id, sourcePathToken: revision?.sourcePathToken ?? pathToken,
          savedRevision: false, historyAllowed, edits };
        docRef.current = next;
        setNoteBox(null);
        setPinned(null);
        setAiContext(null);
        viewer.setDocument(pdf);
        unattached = undefined;
        linkRef.current!.setDocument(pdf, null);
        navigationRef.current!.reset();
        prev?.pdf.loadingTask.destroy();

        // Markup is saved automatically; only documents studyGuide can't store count as having unsaved changes.
        (pdf.annotationStorage as { onSetModified: unknown }).onSetModified = () => {
          if (docRef.current === next && !persistRef.current) markDirty();
        };
        (pdf.annotationStorage as { onResetModified: unknown }).onResetModified = () => {
          // Serializing a subset or printout also resets pdf.js's flag. Only a full save clears ours.
          if (docRef.current === next && exporting.current !== pdf) setDirty(false);
        };

        setDoc(next);
        if (!revision) { nextSelection.current = null; setContentEditing(false); }
        setEditorDirty(false);
        setImageDraft(null);
        setPageDraft(draft => revision && draft ? { ...draft, copy: undefined } : null);
        setNumPages(pdf.numPages);
        setPage(lastPageRef.current);
        setPageInput(String(lastPageRef.current));
        setRotation(revision ? saved?.rotation ?? 0 : 0);
        setDirty(false);
        setTool("select");
        setPending(null);
        setSearchOpen(false);
        setFind({ current: 0, total: 0, state: null });
        document.title = `${name} — studyGuide`;

        setLoading(false);
        // Password-protected documents stay out of Recent: it would keep their bytes and a page-1
        // thumbnail unprotected on disk. Very large files are skipped too — see MAX_RECENT_FILE_BYTES.
        if (!revision && !password && data.byteLength <= MAX_RECENT_FILE_BYTES) void (async () => {
          const thumb = existing?.thumb || (await thumbnailDataUrl(pdf).catch(() => ""));
          if (signal.aborted) return;
          await saveRecent({
            id,
            name,
            size: data.byteLength,
            pages: pdf.numPages,
            openedAt: Date.now(),
            lastPage: pageRef.current,
            thumb,
            data: pdfBlob(data),
          });
        })().catch(() => {});
        return true;
      } catch (err) {
        if (signal.aborted) return;
        const e = err as { name?: string; code?: number; message?: string };
        if (e?.name === "PasswordException") {
          setPending({ name, data, error: e.code === 2 ? "Incorrect password. Try again." : undefined });
        } else {
          tabs.failed(tabKey);
          setError(`Couldn't open “${name}”. ${e?.message ?? "The file may be damaged."}`);
        }
      } finally {
        if (unattached) void unattached.loadingTask.destroy().catch(() => {});
        if (!signal.aborted) setLoading(false);
      }
    },
    [beginOpen, tabs, tabKey],
  );

  const openBlob = useCallback(async (name: string, blob: Blob, notes?: SlideNote[]) => {
    const signal = beginOpen();
    setLoading(true);
    setError(null);
    try {
      const data = await readPdfBlob(blob, signal);
      if (signal.aborted) return true;
      return await openBytes(name, data, undefined, signal, undefined, undefined, undefined, undefined, notes) ?? false;
    } catch (error) {
      if (!signal.aborted) {
        setLoading(false);
        tabs.failed(tabKey);
        setError(`Couldn't open “${name}”. ${(error as Error).message}`);
        return false;
      }
    }
  }, [beginOpen, openBytes, tabs, tabKey]);

  const openFiles = useCallback((files: ArrayLike<File>, courseId?: string) => {
    tabs.open(Array.from(files, file => sourceForFile(file, !!window.studyGuideDesktop, courseId)));
  }, [tabs]);

  useEffect(() => {
    const frame = window.frameElement as HTMLIFrameElement | null;
    if (frame?.inert) return;
    let cancelled = false;
    let timer = 0;
    const poll = async (attempts: number) => {
      if (cancelled) return;
      try {
        const result = await takeIncomingMobileFile();
        if (cancelled) return;
        if (result) { openFiles([result.file]); return; }
      } catch { /* Keep polling; the bridge may not be ready yet. */ }
      if (attempts < 80) timer = window.setTimeout(() => { void poll(attempts + 1); }, 300);
    };
    void poll(0);
    const restart = () => { if (!cancelled && document.visibilityState === "visible") void poll(0); };
    document.addEventListener("visibilitychange", restart);
    window.addEventListener("focus", restart);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", restart);
      window.removeEventListener("focus", restart);
    };
  }, [openFiles]);

  const attachToCourse = useCallback(async (courseId: string, document: StudyDocument) => {
    try {
      await saveCourseDocument(document.id);
      await updateStudyWorkspace(workspace => ({
        ...workspace,
        courses: workspace.courses.map(course => course.id !== courseId ||
          course.documents.some(item => item.id === document.id) ? course :
          { ...course, documents: [...course.documents, document] }),
      }));
      const channel = new BroadcastChannel("studyguide:study-changed");
      channel.postMessage({});
      channel.close();
    } catch {
      setError(`Opened “${document.name}”, but couldn't add it to the course. Try adding it from Recent.`);
    }
  }, []);

  const pickFile = useCallback(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = window.studyGuideDesktop ? "application/pdf,.pdf,.doc,.docx,.ppt,.pptx" : "application/pdf,.pdf,.docx,.pptx";
    input.onchange = () => { if (input.files?.length) openFiles(input.files); };
    input.click();
  }, [openFiles]);

  const openUrl = useCallback(
    async (url: string, courseId?: string) => {
      const signal = beginOpen();
      const host = new URL(url).hostname;
      setLoading(true);
      setError(null);
      setToast(`Opening ${host}…`);
      try {
        let file: { name: string; data: Uint8Array } | null;
        if (window.studyGuideDesktop) {
          // Closing the tab or opening something else stops the download in the desktop shell too,
          // which otherwise keeps every other link waiting until it gives up.
          const desktop = window.studyGuideDesktop;
          const request = crypto.randomUUID();
          const stop = () => { void desktop.cancelFetchPdf(request).catch(() => {}); };
          signal.addEventListener("abort", stop, { once: true });
          try { file = await desktop.fetchPdf(url, request); }
          finally { signal.removeEventListener("abort", stop); }
        } else {
          // The browser edition can only read links whose server allows cross-origin requests.
          // A minute to answer, and a minute for any pause after that: not a limit on the whole download.
          const slow = new AbortController();
          const answering = window.setTimeout(() => slow.abort(), 60_000);
          const res = await fetch(url, { signal: AbortSignal.any([signal, slow.signal]) }).catch(() => {
            throw new Error(`Couldn't download from ${host}. The site may not allow it.`);
          }).finally(() => window.clearTimeout(answering));
          const data = await readPdfResponse(res, signal, undefined, 60_000);
          const rawName = new URL(res.url || url).pathname.split("/").filter(Boolean).pop() || host;
          let name = rawName;
          try { name = decodeURIComponent(rawName); } catch {}
          file = { name: /\.pdf$/i.test(name) ? name : name + ".pdf", data };
        }
        if (signal.aborted) return;
        setToast(null);
        if (!file) { tabs.failed(tabKey); return setLoading(false); }
        const previous = docRef.current;
        const opened = await openBytes(file.name, file.data, undefined, signal);
        if (opened && courseId && docRef.current && docRef.current !== previous) {
          await attachToCourse(courseId, { id: docRef.current.id, name: docRef.current.name });
        }
      } catch (e: any) {
        if (signal.aborted) return;
        setToast(null);
        setLoading(false);
        tabs.failed(tabKey);
        setError(`Couldn't open that link. ${e?.message ?? ""}`.trim());
      }
    },
    [beginOpen, openBytes, tabs, tabKey, attachToCourse],
  );

  const openSample = useCallback(async () => {
    const signal = beginOpen();
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}sample.pdf`, { signal });
      const data = await readPdfResponse(res, signal);
      if (!signal.aborted) await openBytes("studyGuide sample.pdf", data, undefined, signal);
    } catch {
      if (!signal.aborted) { setLoading(false); tabs.failed(tabKey); setError("Couldn't open the sample document."); }
    }
  }, [beginOpen, openBytes, tabs, tabKey]);

  useEffect(() => {
    if (!ocr) return;
    return ocr.onPage(() => setOcrVersion(ocr.version));
  }, [ocr]);
  useOcrSearchRefresh({ session: ocr, searchOpen, phase: ocrPhase, version: ocrVersion, find: findRef, bus: busRef });

  // Remember where the reader left off.
  useEffect(() => {
    if (!doc) return;
    const saved = readView(doc.id);
    if (saved) writeView(doc.id, { ...saved, sidebar, spread });
  }, [doc, sidebar, spread]);
  useEffect(() => {
    if (!doc) return;
    const timer = window.setTimeout(() => void updateLastPage(doc.id, page), 600);
    return () => window.clearTimeout(timer);
  }, [doc, page]);

  // ── Actions ─────────────────────────────────────────────────────────
  const goTo = useCallback((n: number) => {
    const v = viewerRef.current!;
    if (!v.pdfDocument) return;
    v.currentPageNumber = Math.min(Math.max(1, n), v.pagesCount);
  }, []);
  const zoom = (steps: number) => {
    const v = viewerRef.current!;
    if (v.pdfDocument) v.updateScale({ steps, drawingDelay: 150, origin: undefined as unknown as number[] });
  };
  const setScaleValue = (value: string) => {
    const v = viewerRef.current!;
    if (v.pdfDocument) v.currentScaleValue = value;
  };
  const toggleSpread = () => {
    const v = viewerRef.current!;
    const next = !spread;
    setSpread(next);
    writeSetting("studyguide:spread", next ? "1" : "0");
    if (!v.pdfDocument) return;
    const value = v.currentScaleValue;
    v.spreadMode = next ? SpreadMode.ODD : SpreadMode.NONE;
    // Re-fit so "fit width/page" accounts for two pages side by side.
    if (FIT_SCALES.includes(value)) v.currentScaleValue = value;
  };
  const rotate = () => {
    const v = viewerRef.current!;
    if (v.pdfDocument) v.pagesRotation = (v.pagesRotation + 90) % 360;
  };

  const chooseTool = async (next: Tool, editContent = false) => {
    if (!editContent) imageLoad.current++;
    if (contentRef.current && !(await contentRef.current.finish())) return false;
    const v = viewerRef.current!;
    if (!v.pdfDocument) return false;
    try {
      const owner = v.pdfDocument;
      if (next !== "select") await v.firstPagePromise;
      if (v.pdfDocument !== owner) return false;
      const current = Number(v.annotationEditorMode);
      if (current !== TOOL_MODES[next] && !(next === "select" && current === AnnotationEditorType.DISABLE)) {
        v.annotationEditorMode = { mode: TOOL_MODES[next] };
      }
      nextSelection.current = null;
      setPinned(null);
      setTool(next); setContentEditing(editContent); setPhoneToolsOpen(false); return true;
    } catch { flash("Annotations aren’t supported for this document"); return false; }
  };
  const leaveEditMode = () => chooseTool("select");
  const startSigning = async () => { if (await chooseTool("select")) setSigning({ page }); };
  const dismissSignatureSuggestion = () => setDismissedSignaturePages(pages => pages.includes(page) ? pages : [...pages, page]);
  const addSignature = async (pageNumber: number, image: SignatureImage, rect: number[], rememberAs?: string) => {
    if (!doc || docRef.current !== doc || !active) throw new Error("The document changed. Open Sign again.");
    if (placingSignature.current) throw new Error("Another signature is being placed.");
    placingSignature.current = true;
    setPendingStamp({ pdf: doc.pdf, index: pageNumber - 1, previous: stampRects(pageNumber - 1) });
    try {
      if (!(await chooseTool("select")) || docRef.current !== doc) throw new Error("The document changed. Open Sign again.");
      await placeSignature(viewerRef.current!, doc.pdf, pageNumber, image, rect, !!signing);
    } finally {
      placingSignature.current = false;
      setPendingStamp(null);
    }
    if (docRef.current !== doc) return;
    markDirty();
    if (rememberAs !== undefined) {
      try { rememberSignature(image, rememberAs); }
      catch { flash("Signature added to the page, but couldn't be remembered on this device."); return; }
    }
    flash(keys("Signature added. Ctrl+Z to undo; Save copy to export."));
  };
  const insertImage = useCallback(async (file: File) => {
    const editor = contentRef.current, owner = docRef.current, viewer = viewerRef.current;
    if (!editor || !owner || !viewer) return;
    const request = ++imageLoad.current, page = viewer.currentPageNumber;
    const pageView = viewer.getPageView(page-1);
    const sheet = pageView?.div.querySelector(".canvasWrapper")?.getBoundingClientRect();
    const view = containerRef.current?.getBoundingClientRect();
    try {
      // Measure the original page before committing a text edit, which replaces the viewer document.
      const viewport = pageView?.viewport ?? (await owner.pdf.getPage(page)).getViewport({ scale: 1 });
      let visible;
      if (sheet?.width && sheet.height && view) {
        const left = Math.max(sheet.left, view.left), top = Math.max(sheet.top, view.top);
        const width = Math.min(sheet.right, view.right)-left, height = Math.min(sheet.bottom, view.bottom)-top;
        if (width > 0 && height > 0) visible = new DOMRect((left-sheet.left)*viewport.width/sheet.width,
          (top-sheet.top)*viewport.height/sheet.height, width*viewport.width/sheet.width, height*viewport.height/sheet.height);
      }
      const draft = await newImageDraft(file, page, viewport, visible);
      if (request !== imageLoad.current || docRef.current !== owner || !contentRef.current) return;
      if (!(await contentRef.current.finish())) return;
      const current = docRef.current;
      if (request === imageLoad.current && current && (current.sourceId ?? current.id) === (owner.sourceId ?? owner.id)) {
        setImageDraft(draft);
      }
    } catch (err) {
      if (request === imageLoad.current && docRef.current === owner) flash(err instanceof Error ? err.message : "Couldn't insert this image.");
    }
  }, [flash]);

  useEffect(() => {
    if (!doc || tool !== "ink" || drawTool === "Pen") return;
    return drawShapes(containerRef.current!, viewerRef.current!, drawTool, colors.ink!, (page, data) => {
      void markupRef.current!.addShape(page, drawTool, data).catch(() => flash("Couldn't add the shape"));
    });
  }, [doc, tool, drawTool, colors.ink, scale, rotation, flash]);

  const chooseColor = (hex: string) => {
    // The palette sets the color for the next passage. pdf.js leaves the last highlight selected.
    if (tool === "highlight") markupRef.current?.clearEditorSelection();
    setColors((c) => ({ ...c, [tool]: hex }));
    const param = COLOR_PARAM[tool];
    if (param) busRef.current!.dispatch("switchannotationeditorparams", { source: null, type: param, value: hex });
  };

  // ── Highlights and notes ────────────────────────────────────────────
  const liveSelection = useTextSelection(container, !!doc && !contentEditing && tool === "select" && !signing && !noteBox, doc?.pdf);
  // Typing in the popover's note field clears the page selection, so the popover keeps its own copy.
  const selection = pinned ?? liveSelection;
  const highlightColor = colors.highlight ?? HIGHLIGHTS[0].hex;
  const toolRef = useRef(tool);
  toolRef.current = tool;

  const quickHighlight = async (hex: string, note = "", restored?: Range) => {
    const info = selection;
    if (!info && !restored) return false;
    const range = restored ?? info!.range;
    setColors((c) => ({ ...c, highlight: hex }));
    if (pinned || restored) {
      const current = document.getSelection();
      current?.removeAllRanges();
      current?.addRange(range);
    }
    setPinned(null);
    const owner = docRef.current;
    const id = await markupRef.current!.highlightSelection(hex);
    if (owner !== docRef.current) return false;
    if (!id) {
      flash("Couldn't highlight that selection");
      return false;
    }
    if (note) markupRef.current!.setNote(id, note);
    return true;
  };

  const dismissSelection = () => {
    setPinned(null);
    document.getSelection()?.removeAllRanges();
  };

  // Clicking an existing highlight offers recolor, note, Ask AI, and one-click removal.
  useEffect(() => {
    if (!container) return;
    const onDown = () => setPinned(null);
    const onClick = (e: MouseEvent) => {
      if (toolRef.current !== "select" || e.button !== 0) return;
      const current = document.getSelection();
      if (current && !current.isCollapsed) return;
      if ((e.target as HTMLElement).closest("a, .annotationCommentButton, .studyguide-content-layer, .stampEditor")) return;
      const hit = markupRef.current?.markAt(e.clientX, e.clientY);
      if (!hit) return setHighlightMenu(null);
      const stage = container.parentElement!.getBoundingClientRect();
      setHighlightMenu({ id: hit.id, rect: { left: hit.rect.left - stage.left, right: hit.rect.right - stage.left,
        top: hit.rect.top - stage.top, bottom: hit.rect.bottom - stage.top } });
    };
    const onScroll = () => setHighlightMenu(null);
    container.addEventListener("pointerdown", onDown);
    container.addEventListener("click", onClick);
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("click", onClick);
      container.removeEventListener("scroll", onScroll);
    };
  }, [container]);
  useEffect(() => setHighlightMenu(null), [doc, scale, tool]);

  // Clicking an image offers "View larger" and, when it has a web address, "Open in browser".
  useEffect(() => {
    if (!container) return;
    const onClick = (e: MouseEvent) => {
      setImageMenu(null);
      if ((e.target as Element).closest(".studyguide-content-layer, .stampEditor")) return;
      if (toolRef.current !== "select" || e.button !== 0) return;
      const current = document.getSelection();
      if (current && !current.isCollapsed) return;
      if (markupRef.current?.markAt(e.clientX, e.clientY)) return; // highlights take precedence
      const pageEl = (e.target as HTMLElement).closest<HTMLElement>(".page");
      const pageNumber = Number(pageEl?.dataset.pageNumber);
      const view = pageNumber ? (viewerRef.current?.getPageView(pageNumber - 1) as unknown as
        { pdfPage?: { imageCoordinates?: ArrayLike<number> | null }; viewport?: { rotation: number } } | undefined) : undefined;
      const surface = pageEl?.querySelector(".canvasWrapper");
      if (!view?.pdfPage || !view.viewport || !surface) return;
      const box = surface.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      const y = (e.clientY - box.top) / box.height;
      const hits = imageRegions(view.pdfPage, view.viewport.rotation).filter((r) => {
        const w = (r.right - r.left) * box.width;
        const h = (r.bottom - r.top) * box.height;
        // Skip tiny icons and full-page images (scanned pages), where a menu would just get in the way.
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && w >= 40 && h >= 40 && (r.right - r.left) * (r.bottom - r.top) < 0.85;
      });
      if (!hits.length) return;
      const region = hits.reduce((a, b) => ((a.right - a.left) * (a.bottom - a.top) <= (b.right - b.left) * (b.bottom - b.top) ? a : b));
      const link = document.elementsFromPoint(e.clientX, e.clientY)
        .find((el): el is HTMLAnchorElement => el instanceof HTMLAnchorElement && /^https?:/i.test(el.href) && !!el.closest(".annotationLayer"));
      e.preventDefault();
      e.stopPropagation();
      setHighlightMenu(null);
      const stage = container.parentElement!.getBoundingClientRect();
      setImageMenu({ target: { pageNumber, region, rotation: view.viewport.rotation, href: link?.href ?? null }, x: e.clientX - stage.left, y: e.clientY - stage.top });
    };
    const onScroll = () => setImageMenu(null);
    container.addEventListener("click", onClick, true);
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("click", onClick, true);
      container.removeEventListener("scroll", onScroll);
    };
  }, [container]);
  useEffect(() => { setImageMenu(null); setImageView(null); setImageAssistant(null); setImageAskAttachment(null); }, [doc]);
  const menuMark = highlightMenu ? markup.marks.find((m) => m.id === highlightMenu.id) : undefined;

  const removeHighlight = (id: string) => {
    markupRef.current!.remove(id);
    setHighlightMenu(null);
    flash("Highlight removed");
  };

  const [quickPassage, setQuickPassage] = useState<QuickPassage | null>(null);
  const [quickDiscussion, setQuickDiscussion] = useState<SavedDiscussion | null>(null);
  const [imageDiscussion, setImageDiscussion] = useState<SavedDiscussion | null>(null);

  // A saved passage is plain JSON; its crop and selection become live values again before it can be discussed.
  const passageFromSaved = (passage: SavedPassage): QuickPassage => ({
    text: passage.text,
    page: passage.page,
    markId: passage.markId,
    anchor: passage.anchor,
    image: passage.image && {
      dataUrl: passage.image.dataUrl,
      mime: passage.image.mime as ImageSelection["mime"],
      pageNumber: passage.image.pageNumber,
      region: passage.image.region as ImageSelection["region"],
    },
    pageText: passage.pageText,
    surroundingText: passage.surroundingText,
    pageTruncated: passage.pageTruncated,
    pageRecognized: passage.pageRecognized,
    range: restoreRange(passage.range) ?? undefined,
  });

  const continueDiscussion = (discussion: SavedDiscussion) => {
    const passage = passageFromSaved(discussion.passage);
    if (passage.image) {
      setImageDiscussion(discussion);
      setImageAssistant(passage);
    } else {
      setQuickDiscussion(discussion);
      setQuickPassage(passage);
    }
  };

  const saveDiscussion = async (saved: QuickSavePayload, previous: SavedDiscussion | null, liveRange?: Range) => {
    const controller = markupRef.current;
    if (!controller) return;
    const discussion = createSavedDiscussion(saved.passage, saved.turns, previous
      ? { id: previous.id, createdAt: previous.createdAt } : {});
    if (!saved.passage.image) {
      if (saved.passage.markId) controller.setNote(saved.passage.markId, saved.answer);
      else {
        const range = restoreRange(saved.passage.range) ?? liveRange;
        if (range) await quickHighlight(highlightColor, saved.answer, range);
      }
    }
    // Password-protected documents aren't persisted, and saving them must not report success.
    if (await controller.saveDiscussion(discussion)) flash("Discussion saved as a note");
  };

  const askAbout = (text: string | undefined, pageNumber: number | undefined) => {
    setAiContext({ text: typeof text === "string" ? text : "", page: Number.isFinite(pageNumber) ? pageNumber! : 1 });
    setAiOpen(true);
    setHistoryOpen(false);
    document.getSelection()?.removeAllRanges();
  };

  const openImageAssistant = async (selection: ImageSelection,
    anchor?: { left: number; right: number; top: number; bottom: number }) => {
    const current = docRef.current;
    let pageText = "";
    let surroundingText = "";
    let pageTruncated = false;
    let pageRecognized = false;
    if (current) {
      try {
        const text = await documentText(current.pdf);
        if (docRef.current !== current) return;
        pageText = pageTextFromDocument(text.text, selection.pageNumber);
        surroundingText = surroundingPageText(text.text, selection.pageNumber);
        pageTruncated = text.truncated;
        pageRecognized = text.recognized;
      } catch {
        // The image note still tells the model that the crop wasn't visually interpreted.
      }
    }
    setImageDiscussion(null);
    setImageAssistant({ text: "", page: selection.pageNumber, image: selection, ...(anchor ? { anchor } : {}),
      pageText, surroundingText, pageTruncated, pageRecognized });
  };

  const openTextPassage = async (base: QuickPassage) => {
    const current = docRef.current;
    let pageText = "";
    let surroundingText = "";
    let pageTruncated = false;
    let pageRecognized = false;
    if (current) {
      try {
        const text = await documentText(current.pdf);
        if (docRef.current !== current) return;
        pageText = pageTextFromDocument(text.text, base.page);
        surroundingText = surroundingPageText(text.text, base.page);
        pageTruncated = text.truncated;
        pageRecognized = text.recognized;
      } catch { /* no context available */ }
    }
    setQuickDiscussion(null);
    setQuickPassage({ ...base, pageText, surroundingText, pageTruncated, pageRecognized });
  };

  const clearImageAskAttachment = useCallback(() => setImageAskAttachment(null), []);

  const captureAndUseImage = async (target: ImageTarget, use: (selection: ImageSelection) => void | Promise<void>) => {
    const current = docRef.current;
    if (!current) return;
    try {
      const selection = await captureImageTargetSelection(current.pdf, target);
      if (docRef.current !== current) return;
      setImageMenu(null);
      await use(selection);
    } catch {
      flash("Couldn't read that image. Try opening it larger first.");
    }
  };

  const openImageInChat = (selection: ImageSelection) => {
    setAiContext({ text: "", page: selection.pageNumber });
    setImageAskAttachment({ dataUrl: selection.dataUrl, page: selection.pageNumber, nonce: crypto.randomUUID() });
    setImageView(null);
    setImageAssistant(null);
    setImageDiscussion(null);
    setAiOpen(true);
    setHistoryOpen(false);
    document.getSelection()?.removeAllRanges();
  };

  const askImageInChat = (target: ImageTarget) => captureAndUseImage(target, openImageInChat);

  const discussImage = (target: ImageTarget) => {
    const menu = imageMenu;
    const anchor = menu
      ? { left: menu.x - 20, right: menu.x + 20, top: menu.y - 12, bottom: menu.y + 12 }
      : { left: window.innerWidth / 2 - 20, right: window.innerWidth / 2 + 20,
        top: window.innerHeight / 2 - 12, bottom: window.innerHeight / 2 + 12 };
    return captureAndUseImage(target, selection => openImageAssistant(selection, anchor));
  };

  useEffect(() => setContainer(containerRef.current), []);
  // Panels and focus mode change the space the page has: re-fit "auto"/"fit" zoom once they finish sliding.
  useEffect(() => {
    const refit = () => {
      const v = viewerRef.current;
      if (!v?.pdfDocument || !FIT_SCALES.includes(v.currentScaleValue)) return;
      // PDF.js hides the ink layer during a refit. Its pointer offsets are invalid until it is visible again.
      if (containerRef.current?.querySelector(".annotationEditorLayer.inkEditing.drawing")) {
        timer = window.setTimeout(refit, 280);
        return;
      }
      v.currentScaleValue = v.currentScaleValue;
    };
    let timer = window.setTimeout(refit, 280);
    return () => window.clearTimeout(timer);
  }, [aiOpen, sidebar, sidebarTab, focus, effectiveSidebarWidth, effectiveAiWidth, windowWidth]);
  useEffect(() => {
    const stage = container?.parentElement;
    if (!stage) return;
    const measure = () => {
      setStageWidth(stage.clientWidth);
      setStageHeight(stage.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [container]);

  // pdf.js shows a small note button on highlights that have a note; open studyGuide's note box from it.
  useEffect(() => {
    if (!container) return;
    const onClick = (e: MouseEvent) => {
      const button = (e.target as HTMLElement).closest(".annotationCommentButton");
      const editorDiv = button?.parentElement?.closest<HTMLElement>("[id]");
      const markId = editorDiv && markupRef.current?.markForEditorId(editorDiv.id);
      if (!button || !markId) return;
      e.preventDefault();
      e.stopPropagation();
      const mark = markupRef.current!.state.marks.find((m) => m.id === markId);
      const stage = container.parentElement!.getBoundingClientRect();
      const r = button.getBoundingClientRect();
      setNoteBox({ markId, anchor: { x: r.left + r.width / 2 - stage.left, top: r.top - stage.top, bottom: r.bottom - stage.top },
        quote: mark?.text ?? "", initial: mark?.note ?? "" });
    };
    container.addEventListener("click", onClick, true);
    return () => container.removeEventListener("click", onClick, true);
  }, [container]);

  // Save notes and highlights before the window goes away.
  useEffect(() => {
    const flush = () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      markupRef.current?.sync();
      markupRef.current?.flush();
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  const currentBytes = async (doc = docRef.current, pages = organized) => {
    if (!doc || exporting.current === doc.pdf) return null;
    exporting.current = doc.pdf;
    const signal = opening.current!.signal;
    // Marks on pages that haven't been drawn yet aren't in pdf.js's annotation storage; add them for this copy only.
    // (pdf.js saves only entries keyed with its editor prefix.)
    const storage = doc.pdf.annotationStorage;
    const keys: string[] = [];
    try {
      await doc.markupReady;
      if (docRef.current !== doc) return null;
      const unrendered = await markupRef.current!.unrenderedMarks(doc.pdf);
      for (const data of unrendered) {
        const key = `pdfjs_internal_editor_studyguide-unrendered-${keys.length}`;
        storage.setValue(key, data);
        keys.push(key);
      }
      // An empty list requests the full PDF. For page copies, ignore marks on omitted pages, but keep form values.
      const kept = pages?.length ? keptIndexes(pages) : null;
      const annotated = [...storage].some(([, value]) => !kept || typeof value?.pageIndex !== "number" || kept.has(value.pageIndex));
      if (pages?.length) return { bytes: await copyPdfPages(doc.pdf, pages, signal, doc.password), annotated };
      return { bytes: annotated ? await doc.pdf.saveDocument() : await doc.pdf.getData(), annotated };
    } finally {
      for (const key of keys) storage.remove(key);
      if (exporting.current === doc.pdf) exporting.current = null;
    }
  };

  const copyName = organized && doc ? doc.name.replace(/\.pdf$/i, "") + " (organized).pdf" : doc?.name ?? "document.pdf";
  // Where the reader's page ended up in the organized copy; the first page if it was deleted.
  const organizedPage = (n: number) => organized ? Math.max(1, organized.findIndex(p => !p.source && p.page === n) + 1) : n;
  const saveBytes = (bytes: Uint8Array) => {
    saveBlob(pdfBlob(bytes), copyName.toLowerCase().endsWith(".pdf") ? copyName : `${copyName}.pdf`);
  };

  const exportPages = async (pages: number[]) => {
    if (contentRef.current && !(await contentRef.current.finish())) return;
    const source = docRef.current;
    if (!source || (source.sourceId ?? source.id) !== (doc?.sourceId ?? doc?.id)) return;
    try {
      const copy = await currentBytes(source, pages.map(page => ({ page })));
      if (docRef.current !== source) return;
      if (!copy) { flash("Another export is in progress. Try again in a moment."); return; }
      saveBlob(pdfBlob(copy.bytes), source.name.replace(/\.pdf$/i, "") + " (selected pages).pdf");
    } catch {
      if (docRef.current === source) flash("Couldn't export the selected pages.");
    }
  };

  const exportNotes = async (format: "markdown" | "json") => {
    if (!doc) return;
    const controller = markupRef.current!;
    try {
      await doc.markupReady;
      if (docRef.current !== doc) return;
      controller.sync();
      if (format === "markdown") {
        const ok = await copyText(notesMarkdown(doc.name, controller.state));
        if (docRef.current === doc) flash(ok ? "Markdown copied" : "Copy failed");
      } else {
        const json = await notesJson(doc, controller.state);
        if (docRef.current === doc) saveBlob(new Blob([json], { type: "application/json" }), doc.name.replace(/\.pdf$/i, "") + ".notes.json");
      }
    } catch {
      if (docRef.current === doc) flash("Couldn't export notes");
    }
  };

  const download = async () => {
    if (contentRef.current && !(await contentRef.current.finish())) return;
    const doc = docRef.current;
    if (!doc || savingCopy.current) return;
    savingCopy.current = true;
    const revision = editRevision.current;
    try {
      const copy = await currentBytes(doc, organized);
      if (!copy || docRef.current !== doc) return;
      const withText = await copyWithText(ocr, copy.bytes, organized?.map(p => p.source ? 0 : p.page));
      if (docRef.current !== doc) return;
      const name = doc.sourceId ? copyName.replace(/\.pdf$/i, "") + " (edited).pdf" : copyName;
      const blob = pdfBlob(withText.bytes);
      saveBlob(blob, /\.pdf$/i.test(name) ? name : name + ".pdf");
      if (editRevision.current === revision) setDirty(false);
      const changes = changesForCopy(doc, copy.annotated, organized);
      let historyMessage = "";
      if (changes.length && doc.historyAllowed && blob.size <= MAX_RECENT_FILE_BYTES) {
        try {
          const original = doc.edits?.original ?? pdfBlob(await doc.pdf.getData());
          await saveVersion({ id: doc.sourceId ?? doc.id, name: doc.name, data: original },
            { id: await contentKey(withText.bytes), name, data: blob }, changes);
        } catch { historyMessage = "Copy exported. Couldn’t save its version history on this device."; }
      } else if (changes.length) {
        historyMessage = "Copy exported. History is available for unencrypted PDFs up to 50 MB.";
      }
      if (docRef.current !== doc) return;
      setError(null);
      if (doc.sourceId) {
        await openBytes(name, withText.bytes, undefined, beginOpen(), organizedPage(pageRef.current), undefined, doc, organized);
      } else if (organized) {
        setPageDraft(draft => draft?.pages === organized ? { ...draft, copy: withText.bytes } : draft);
        flash(withText.problem ? savedMessage({ markup: copy.annotated, ...withText }) : "Downloading organized copy", withText.problem ? 6000 : undefined);
      } else {
        flash(savedMessage({ markup: copy.annotated, ...withText }), withText.problem ? 6000 : undefined);
      }
      if (historyMessage) {
        flash(historyMessage + (withText.problem ? ` ${savedMessage({ markup: copy.annotated, ...withText })}` : ""), 6000);
      } else if (doc.sourceId && withText.problem) {
        flash(savedMessage({ markup: copy.annotated, ...withText }), 6000);
      }
    } catch {
      if (docRef.current === doc) {
        if (dirty) setDirty(true);
        setError("Couldn't save a copy of this document.");
      }
    } finally { savingCopy.current = false; }
  };

  const persistEdit = async (previous: OpenDoc, bytes: Uint8Array, change: PdfChange) => {
    const current = docRef.current;
    const desktop = window.studyGuideDesktop;
    if (!current || current.sourceId !== (previous.sourceId ?? previous.id)) return;
    if (!previous.sourcePathToken || !desktop?.saveDocument) return;
    const changes = changesForCopy(previous, previous.pdf.annotationStorage.size > 0);
    changes.push(change);
    let historySaved = false;
    if (previous.historyAllowed && bytes.byteLength <= MAX_RECENT_FILE_BYTES) {
      try {
        const original = previous.edits?.original ?? pdfBlob(await previous.pdf.getData());
        await saveVersion({ id: previous.sourceId ?? previous.id, name: previous.name, data: original },
          { id: await contentKey(bytes), name: previous.name, data: pdfBlob(bytes) }, changes);
        historySaved = true;
      } catch { /* The file write still proceeds; the edited PDF remains usable. */ }
    }
    const result = await desktop.saveDocument(previous.sourcePathToken, bytes);
    if (!result.ok) {
      flash(`Couldn't save the edit to the original file: ${result.error ?? "unknown error"}`);
      return;
    }
    const sourceId = previous.sourceId ?? previous.id;
    const recent = await getRecent(sourceId).catch(() => undefined);
    await saveRecent({
      id: sourceId, name: previous.name, size: bytes.byteLength, pages: current.pdf.numPages,
      openedAt: recent?.openedAt ?? Date.now(), lastPage: pageRef.current,
      thumb: recent?.thumb ?? await thumbnailDataUrl(current.pdf).catch(() => ""),
      data: pdfBlob(bytes),
    }).catch(() => {});
    const saved = { ...current, savedRevision: true };
    docRef.current = saved;
    setDoc(saved);
    setError(null);
    flash(historySaved ? "Edit saved to the original file." : "Edit saved. Version history is available for unencrypted PDFs up to 50 MB.");
  };

  const print = async () => {
    if (printCopy || preparingPrint.current) return;
    preparingPrint.current = true;
    try {
      if (contentRef.current && !(await contentRef.current.finish())) return;
      const source = docRef.current;
      if (!source) return;
      const copy = await currentBytes(source);
      if (!copy || docRef.current !== source) return;
      if (!window.studyGuideDesktop) { printPdfBytes(copy.bytes); return; }
      const snapshot = await loadPdf(copy.bytes, opening.current!.signal, source.password);
      if (docRef.current !== source) { void snapshot.loadingTask.destroy(); return; }
      setPrintCopy({ pdf: snapshot, bytes: copy.bytes, page: organizedPage(page), name: source.name });
    } catch {
      if (docRef.current === doc) setError("Couldn't print this document.");
    } finally {
      preparingPrint.current = false;
    }
  };

  const printPdfBytes = (bytes: Uint8Array) => {
    const url = URL.createObjectURL(pdfBlob(bytes));
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    frame.src = url;
    frame.onload = () => {
      setTimeout(() => {
        try {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
        } catch {
          // The desktop shell denies blob: pop-ups, so a saved copy is the working fallback there.
          if (window.studyGuideDesktop) { saveBytes(bytes); flash("Couldn't print — saved a copy instead"); }
          else window.open(url, "_blank");
        }
      }, 250);
    };
    document.body.appendChild(frame);
    setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  };

  useEffect(() => {
    const open = async (source: OpenSource) => {
      switch (source.kind) {
        case "bytes":
          await openBytes(source.name, new Uint8Array(source.data.buffer, source.data.byteOffset, source.data.byteLength), source.password,
            undefined, undefined, undefined, undefined, undefined, source.notes, source.pathToken);
          if (source.note && docRef.current?.name === source.name) flash(source.note);
          break;
        case "blob":
          {
            const previous = docRef.current;
            const opened = await openBlob(source.name, source.blob, source.notes);
            if (!opened && source.recentId) void removeRecent(source.recentId);
            else if (opened && source.courseId && docRef.current && docRef.current !== previous) {
            await attachToCourse(source.courseId, { id: docRef.current.id, name: docRef.current.name });
            }
          }
          break;
        case "word": {
          const signal = beginOpen();
          setLoading(true); setError(null); setToast(`Converting ${source.name} to PDF…`);
          try {
            const converted = source.file && window.studyGuideDesktop
              ? await window.studyGuideDesktop.openDocument(source.file)
              : await convertDocx(source.file, signal);
            if (signal.aborted) return;
            setToast(null);
            const name = "name" in converted ? converted.name : source.name.replace(/\.docx$/i, ".pdf");
            const data = new Uint8Array(converted.data);
            const notes = [...(converted.notes ?? []), ...(source.notes ?? [])];
            const opened = await openBytes(name, data, undefined, signal,
              undefined, undefined, undefined, undefined, notes);
            if (opened && source.courseId && docRef.current) {
              await attachToCourse(source.courseId, { id: docRef.current.id, name: docRef.current.name });
            }
          } catch (error) {
            if (signal.aborted) return;
            setToast(null); setLoading(false); tabs.failed(tabKey);
            setError(`Couldn't convert “${source.name}” to PDF. ${(error as Error).message}`);
          }
          break;
        }
        case "presentation": {
          const signal = beginOpen();
          setLoading(true); setError(null); setToast(`Converting ${source.name}…`);
          try {
            const result = await convertPptx(source.blob, signal);
            if (signal.aborted) return;
            setToast(null);
            const opened = await openBytes(source.name.replace(/\.pptx$/i, ".pdf"), result.data, undefined, signal,
              undefined, undefined, undefined, undefined, result.notes);
            if (opened && source.courseId && docRef.current) {
              await attachToCourse(source.courseId, { id: docRef.current.id, name: docRef.current.name });
            }
          } catch (error) {
            if (signal.aborted) return;
            setToast(null); setLoading(false); tabs.failed(tabKey);
            setError(`Couldn't convert “${source.name}”. ${(error as Error).message}`);
          }
          break;
        }
        case "sample": await openSample(); break;
        case "url": await openUrl(source.url, source.courseId); break;
        case "converting": setLoading(true); setToast(`Converting ${source.name} to PDF…`); break;
        case "error": setLoading(false); setToast(null); setError(source.message); tabs.failed(tabKey); break;
      }
    };
    tabs.bind(tabKey, { open: source => { void open(source); }, back: () => backRef.current(), flush: async () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      markupRef.current?.sync();
      await markupRef.current?.flush();
      opening.current?.abort();
    } });
  }, [tabs, tabKey, openBytes, openBlob, openSample, openUrl, beginOpen, flash, attachToCourse]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === "studyguide:theme" && ["light", "dark", "porcelain", "midnight"].includes(event.newValue ?? "")) {
        document.documentElement.dataset.theme = event.newValue!; setTheme(event.newValue!);
      }
      if (event.key === "studyguide:night") setNight(event.newValue === "1");
      if (event.key === "studyguide:wheel-paging") setWheelPaging(event.newValue === "1");
      if (event.key === "studyguide:scan-language" || event.key === null) setScanLanguages(scanLanguagesFrom(event.newValue));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useEffect(() => { if (active) window.studyGuideDesktop?.setTheme(theme); }, [active, theme]);
  // The update banner appears once a new version has been downloaded (the status reports that right away too).
  useEffect(() => window.studyGuideDesktop?.onUpdateStatus((status) => {
    if (status.state === "ready" && status.version) setUpdateVersion(status.version);
  }), []);

  const setThemeTo = (next: "light" | "dark" | "porcelain" | "midnight") => {
    document.documentElement.dataset.theme = next;
    writeSetting("studyguide:theme", next);
    setTheme(next);
  };

  const openPomodoroSettings = () => {
    setSettingsSection("Pomodoro");
    setDialog("settings");
  };

  const toggleFocus = async () => {
    const next = !focus;
    if (next && contentEditing) leaveEditMode();
    setFocus(next);
    try {
      if (next && !document.fullscreenElement) await document.documentElement.requestFullscreen();
      if (!next && document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* fullscreen can be refused; focus mode still hides the chrome */
    }
  };

  useEffect(() => {
    const onFs = () => !document.fullscreenElement && setFocus(false);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  useEffect(() => { writeSetting("studyguide:sidebar", sidebar ? "1" : "0"); }, [sidebar]);
  const setNightTo = (next: boolean) => {
    if (!writeSetting("studyguide:night", next ? "1" : "0")) flash("PDF dark mode changed, but couldn't save the preference.");
    setNight(next);
  };

  // ── Keyboard shortcuts ──────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (tabs.active !== tabKey) return;
      const mod = e.ctrlKey || e.metaKey;
      const target = e.target;
      const typing = target instanceof Element && (target.closest("input, textarea, select, .freeTextEditor") ||
        (target instanceof HTMLElement && target.isContentEditable));
      if (e.altKey && !mod && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        if (e.defaultPrevented) return;
        if (typing || signing || pending || imageView || printCopy || document.querySelector('[aria-modal="true"]')) {
          // Chromium can leave the web reader here; macOS uses Option+arrow for native text editing.
          if (!IS_MAC && !window.studyGuideDesktop) e.preventDefault();
        } else if (docRef.current) {
          e.preventDefault();
          if (e.key === "ArrowLeft") navigationRef.current?.back();
          else navigationRef.current?.forward();
        }
        return;
      }
      if (printCopy) {
        if ((e.ctrlKey || e.metaKey) && ["p", "o", "w", "t", "s", ",", "tab"].includes(e.key.toLowerCase())) e.preventDefault();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault(); tabs.library(); return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "w") {
        e.preventDefault(); void tabs.close(tabKey); return;
      }
      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault(); tabs.cycle(e.shiftKey ? -1 : 1); return;
      }
      if (signing) return;

      if (mod && e.key === ",") {
        e.preventDefault();
        setDialog("settings");
        return;
      }
      if (mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        if (e.shiftKey) openUrlDialog();
        else pickFile();
        return;
      }
      if (!docRef.current) return;
      // A dialog owns the keyboard, and closes itself on Escape. The reader's shortcuts are swallowed
      // rather than left to act on the document behind it (or to fall through to the browser's own).
      if (dialog || pending || imageView) {
        const key = e.key.toLowerCase();
        if (mod && (["f", "s", "p", "=", "+", "-", "0", "\\"].includes(key) || (!typing && (key === "z" || key === "y")))) e.preventDefault();
        return;
      }

      if (mod && !typing && Number(viewerRef.current?.annotationEditorMode) === AnnotationEditorType.NONE
        && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
        e.preventDefault();
        busRef.current?.dispatch("editingaction", { source: null, name: e.shiftKey || e.key.toLowerCase() === "y" ? "redo" : "undo" });
      } else if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => document.getElementById("studyguide-search")?.focus());
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        download();
      } else if (mod && e.key.toLowerCase() === "p") {
        e.preventDefault();
        print();
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        zoom(1);
      } else if (mod && e.key === "-") {
        e.preventDefault();
        zoom(-1);
      } else if (mod && e.key === "0") {
        e.preventDefault();
        setScaleValue("auto");
      } else if (mod && e.key === "\\") {
        e.preventDefault();
        setSidebar((s) => !s);
      } else if (typing || mod || e.altKey) {
        return;
      } else if (selection && tool === "select" && /^h$/i.test(e.key)) {
        e.preventDefault();
        void quickHighlight(highlightColor);
      } else if (selection && tool === "select" && /^n$/i.test(e.key)) {
        e.preventDefault();
        document.querySelector<HTMLInputElement>(".pop-note")?.focus();
      } else if (highlightMenu && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        removeHighlight(highlightMenu.id);
      } else if (e.key === "Escape") {
        if (highlightMenu) setHighlightMenu(null);
        else if (noteBox) setNoteBox(null);
        else if (searchOpen) setSearchOpen(false);
        else if (contentRef.current?.deselect()) return;
        else if (Number(viewerRef.current?.annotationEditorMode) === AnnotationEditorType.STAMP) {
          viewerRef.current!.annotationEditorMode = { mode: AnnotationEditorType.NONE };
        }
        else if (contentEditing || tool !== "select") void leaveEditMode();
        else if (focus) toggleFocus();
      } else if (e.key === "f" || e.key === "F") {
        toggleFocus();
      } else if (e.key === "?") {
        setDialog("shortcuts");
      } else if (e.key === "2") {
        toggleSpread();
      } else if (e.key === "r" || e.key === "R") {
        rotate();
      } else {
        const t = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
        if (t) {
          if (focus && t.id !== "select") void toggleFocus();
          chooseTool(t.id);
        }
        else if (e.key === "Home") goTo(1);
        else if (e.key === "End") goTo(numPages);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    if (tabs.active !== tabKey) return false;
    if (dialog) { setDialog(null); return true; }
    if (historyOpen) { setHistoryOpen(false); return true; }
    if (noteBox) { setNoteBox(null); return true; }
    if (highlightMenu) { setHighlightMenu(null); return true; }
    if (quickPassage) { setQuickPassage(null); return true; }
    if (phoneToolsOpen) { setPhoneToolsOpen(false); return true; }
    if (searchOpen) { setSearchOpen(false); return true; }
    if (aiOpen) { setAiOpen(false); return true; }
    if (phone && sidebar) { setSidebar(false); return true; }
    if (navigation.back) { navigationRef.current?.back(); return true; }
    return false;
  };

  const menuCommandRef = useRef<(command: "print") => void>(() => {});
  menuCommandRef.current = (command) => {
    if (tabs.active !== tabKey || command !== "print" || !docRef.current) return;
    if (signing || dialog || pending || imageView || printCopy || document.querySelector('[aria-modal="true"]')) return;
    void print();
  };
  useEffect(() => window.studyGuideDesktop?.onMenuCommand?.((command) => menuCommandRef.current(command)), []);

  // ── Drag & drop anywhere ────────────────────────────────────────────
  useEffect(() => {
    let depth = 0;
    let internal = false; // dragging text or images from inside studyGuide isn't an "open" gesture
    const hasFiles = (e: DragEvent) => {
      const types = e.dataTransfer?.types ?? [];
      return !internal && (types.includes("Files") || types.includes("text/uri-list") || types.includes("text/plain"));
    };
    const focusedImageDrop = (e: DragEvent) => !!focusedImageDropHandler()
      && ((e.dataTransfer?.types.includes("Files") ?? false) || imageFiles(e.dataTransfer?.files).length > 0);
    const droppedUrl = (data: DataTransfer) => {
      const fromList = data.getData("text/uri-list").split(/\r?\n/).find((line) => line.trim() && !line.startsWith("#"));
      return parseWebUrl(fromList) ?? parseWebUrl(data.getData("text/plain"));
    };
    const start = () => (internal = true);
    const end = () => (internal = false);
    const hasCourseOrOrganizerTarget = (e: DragEvent) =>
      !!(e.target as Element)?.closest?.(".sidebar-organizer, .library-course-card");
    const enter = (e: DragEvent) => {
      if (focusedImageDrop(e)) { e.preventDefault(); setDragging(false); return; }
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(!(e.dataTransfer?.types.includes("Files") && hasCourseOrOrganizerTarget(e)));
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (--depth <= 0) {
        depth = 0;
        setDragging(false);
      }
    };
    const over = (e: DragEvent) => {
      if (focusedImageDrop(e)) { e.preventDefault(); return; }
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      const handler = focusedImageDropHandler();
      if (handler && e.dataTransfer?.files.length) {
        e.preventDefault();
        depth = 0;
        setDragging(false);
        void handler(imageFiles(e.dataTransfer.files));
        return;
      }
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (e.dataTransfer?.files.length && hasCourseOrOrganizerTarget(e)) return;
      const files = e.dataTransfer?.files;
      const url = !files?.length && e.dataTransfer ? droppedUrl(e.dataTransfer) : null;
      if (files?.length) openFiles(files);
      else if (url) openUrlDialog(url);
      else setError("Drop a PDF file or a link to a PDF.");
    };
    // Pasting a link (outside text fields) fills in Open from URL too.
    const paste = (e: ClipboardEvent) => {
      if (signing || (e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable=true], .freeTextEditor")) return;
      const image = contentRef.current && Array.from(e.clipboardData?.files ?? []).find(file => /^image\/(png|jpeg)$/i.test(file.type));
      if (image) { e.preventDefault(); void insertImage(image); return; }
      const url = parseWebUrl(e.clipboardData?.getData("text/plain"));
      if (!url) return;
      e.preventDefault();
      openUrlDialog(url);
    };
    window.addEventListener("dragstart", start);
    window.addEventListener("dragend", end);
    window.addEventListener("paste", paste);
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragstart", start);
      window.removeEventListener("dragend", end);
      window.removeEventListener("paste", paste);
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [openFiles, signing, insertImage]);

  const runFind = (query: string, opts: { again?: boolean; previous?: boolean; caseSensitive?: boolean; entireWord?: boolean }) =>
    busRef.current!.dispatch("find", {
      source: null,
      type: opts.again ? "again" : "",
      query,
      caseSensitive: !!opts.caseSensitive,
      entireWord: !!opts.entireWord,
      highlightAll: true,
      findPrevious: !!opts.previous,
      matchDiacritics: false,
    });

  const closeSearch = () => {
    setSearchOpen(false);
    busRef.current!.dispatch("findbarclose", { source: null });
  };

  const openCourseDocument = useCallback((document: StudyDocument) => {
    if (doc?.id === document.id) return;
    void getCourseDocument(document.id).then(file => {
      if (!file) {
        setError(`${document.name} is no longer on this device. Import it again to restore it.`);
        return;
      }
      tabs.open([{ kind: "blob", name: file.name, blob: file.data, recentId: file.id }]);
    }).catch(() => setError(`Couldn't open ${document.name}. Try importing it again.`));
  }, [doc?.id, tabs]);

  const importFolderToCourse = useCallback(async (courseId: string, selection: FolderSelection, selected: Set<string>) => {
    const files = filesIn(selection.tree, selected);
    const ids = new Map<string, string>();
    const documents: StudyDocument[] = [];
    const signal = new AbortController().signal;
    for (const item of files) {
      try {
        const presentation = !item.converted && /\.pptx$/i.test(item.name);
        const converted = presentation ? await convertPptx(item.file, signal) : null;
        const notes = converted?.notes ?? item.notes ?? [];
        const data = converted?.data ?? await readPdfBlob(item.file, signal);
        const id = await contentKey(data);
        const pdf = await loadPdf(data, signal);
        const name = presentation ? item.name.replace(/\.pptx$/i, ".pdf") : item.name;
        if (notes.length) { rememberNotes(pdf, notes); await saveNotes(id, notes); }
        if (!await saveCourseFile({ id, name, size: data.byteLength, pages: pdf.numPages, addedAt: Date.now(), data: new Blob([new Uint8Array(data)], { type: "application/pdf" }) })) continue;
        ids.set(item.path, id);
        documents.push({ id, name });
      } catch { /* a damaged file is reported as skipped */ }
    }
    if (!documents.length) return { imported: 0, skipped: files.length };
    const toTree = (nodes: FolderNode[]): CourseTreeNode[] => {
      const result: CourseTreeNode[] = [];
      for (const node of nodes) {
        if (node.kind === "folder") {
          const children = toTree(node.children);
          if (children.length) result.push({ kind: "folder", id: node.id, name: node.name, path: node.path, children });
        } else {
          const documentId = ids.get(node.path);
          if (documentId) result.push({ kind: "file", id: node.id, name: node.name, path: node.path, documentId });
        }
      }
      return result;
    };
    await updateStudyWorkspace(workspace => ({
      ...workspace,
      courses: workspace.courses.map(course => course.id === courseId ? {
        ...course,
        documents: [...course.documents, ...documents.filter(doc => !course.documents.some(saved => saved.id === doc.id))],
        folder: { name: selection.name, tree: toTree(selection.tree) },
      } : course),
    }));
    const channel = new BroadcastChannel("studyguide:study-changed");
    channel.postMessage({});
    channel.close();
    return { imported: documents.length, skipped: files.length - documents.length };
  }, []);

  const updateCourse = useCallback((courseId: string, update: (course: StudyCourse) => StudyCourse) => {
    void updateStudyWorkspace(workspace => ({
      ...workspace,
      courses: workspace.courses.map(course => course.id === courseId ? update(course) : course),
    })).then(() => {
      const channel = new BroadcastChannel("studyguide:study-changed");
      channel.postMessage({});
      channel.close();
    }).catch(() => setError("Couldn't save that course change. Try again."));
  }, []);

  const selectStudyCourse = useCallback((course: StudyCourse | null) => setStudyCourse(course), []);
  const toggleStudyMode = () => {
    const entering = !(aiOpen && sidebarTab === "courses");
    setSidebar(true);
    setSidebarTab(entering ? "courses" : "pages");
    setAiOpen(entering);
  };
  const beginPanelResize = (side: "left" | "right", event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = side === "left" ? sidebarWidth : aiWidth;
    let next = startWidth;
    const move = (pointer: PointerEvent) => {
      const delta = side === "left" ? pointer.clientX - startX : startX - pointer.clientX;
      next = side === "left"
        ? Math.min(480, Math.max(210, startWidth + delta))
        : Math.min(720, Math.max(300, Math.min(startWidth + delta, window.innerWidth - 360)));
      if (side === "left") setSidebarWidth(next);
      else setAiWidth(next);
    };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      writeSetting(side === "left" ? "studyguide:sidebar-width" : "studyguide:ai-width", String(Math.round(next)));
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
  };

  const reading = useMemo(() => doc ? readingStats(studyActivities, doc.id, pageWords) : null,
    [studyActivities, doc?.id, pageWords]);
  const remainingWords = useMemo(() => wordsRemaining(pageWords, page), [pageWords, page]);
  const standardMinutesRemaining = useMemo(() => targetMinutes(remainingWords, targetWpm),
    [remainingWords, targetWpm]);
  const readingWpm = reading?.readingWpm ?? null;
  const hasReading = readingWpm != null;
  const effectiveWpm = readingWpm ?? targetWpm;
  const estimatedMinutesRemaining = targetMinutes(remainingWords, effectiveWpm);
  const averageMinutesPerPage = reading?.avgMinutesPerPage
    ?? (reading?.avgTextWordsPerPage ? Math.round(reading.avgTextWordsPerPage / targetWpm * 10) / 10 : null);

  return (
    <div
      className="app"
      data-library={!doc || undefined}
      data-platform={window.studyGuideDesktop?.platform}
      data-focus={focus || undefined}
      data-sidebar={(sidebar && !!doc && !focus) || undefined}
      data-night={night || undefined}
      data-phone-tools={phoneToolsOpen || undefined}
      data-dialog={dialog || undefined}
      data-content-edit={contentEditing || undefined}
      data-tool={tool}
      style={{ "--sidebar-w": `${effectiveSidebarWidth}px`, "--ai-w": `${effectiveAiWidth}px` } as CSSProperties}
    >
      <header className="topbar" ref={headerRef}>
        <div className="topbar-left">
          <button className="brand" onClick={doc ? () => tabs.library() : undefined} title={doc ? "Back to library" : "studyGuide"}>
            <img className="brand-mark" src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" />
            <span className="brand-name">studyGuide</span>
          </button>
          {doc && (
            <>
              <IconButton icon="sidebar" label={keys("Toggle sidebar (Ctrl+\\)")} active={sidebar} onClick={() => { setSidebar(!sidebar); setPhoneToolsOpen(false); }} />
              {!multipleTabs && <div className="doc-title" title={doc.name}>
                <span>{doc.name}</span>
                {unsaved && <span className="dirty-dot" role="img" aria-label="Unsaved changes" title="Unsaved changes" />}
              </div>}
            </>
          )}
        </div>

        <div className="topbar-center">
          {doc && (
            <div className="segmented" role="toolbar" aria-label="Tools">
              {TOOLS.map((t) => (
                <button
                  key={t.id}
                  className={!contentEditing && tool === t.id ? "on" : ""}
                  aria-label={t.label}
                  aria-pressed={!contentEditing && tool === t.id}
                  onClick={() => chooseTool(t.id)}
                  title={`${t.id === "highlight" ? "Automatically highlight selected text" : t.label} (${t.key})`}
                >
                  <Icon name={t.icon} size={16} />
                  <span>{t.label}</span>
                </button>
              ))}
              <button onClick={startSigning} aria-label="Sign" title="Add a signature"><Icon name="signature" size={16} /><span>Sign</span></button>
              <button className={contentEditing ? "on edit-mode-toggle" : "edit-mode-toggle"} aria-pressed={contentEditing}
                aria-label={contentEditing ? "Exit edit mode" : "Edit mode"} title={contentEditing ? "Exit edit mode" : "Edit existing text and images"}
                onClick={() => contentEditing ? leaveEditMode() : chooseTool("select", true)}>
                <Icon name={contentEditing ? "check" : "edit"} size={16} /><span>{contentEditing ? "Exit edit mode" : "Edit mode"}</span>
              </button>
              {contentEditing && <>
                <button data-insert-image="" aria-label="Insert image" title={keys("Insert a PNG or JPEG, or paste with Ctrl+V")}
                  onClick={() => imageFile.current?.click()}><Icon name="camera" size={16} /><span>Insert image</span></button>
                <input hidden ref={imageFile} type="file" accept="image/png,image/jpeg" aria-label="Image to insert" onChange={event => {
                  const file = event.target.files?.[0]; event.target.value = "";
                  if (file) void insertImage(file);
                }} />
              </>}
              {(doc.sourceId || editorDirty) && <button aria-label="Save copy" title="Save edited copy" onClick={download}><Icon name="download" size={16} /><span>Save copy</span></button>}
            </div>
          )}
        </div>

        <div className="topbar-right">
          {doc && (
            <>
              <IconButton icon="search" label={keys("Search (Ctrl+F)")} active={searchOpen} onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))} />
              <PomodoroTimer active={active} focusMode={focus} onToggleFocusMode={toggleFocus} onOpenSettings={openPomodoroSettings} />
              <span className="topbar-right-spacer" />
              <IconButton icon="sparkle" label="Ask AI" active={aiOpen} onClick={() => { setHistoryOpen(false); setAiOpen(!aiOpen); }} />
            </>
          )}
          <MoreMenu
            items={[
              ...(doc
                ? ([
                    ...(navigation.back ? [{ kind: "action", icon: "chevronLeft", label: "Back", shortcut: keys("Alt+←"), onSelect: () => navigationRef.current?.back() }] : []),
                    ...(navigation.forward ? [{ kind: "action", icon: "chevronRight", label: "Forward", shortcut: keys("Alt+→"), onSelect: () => navigationRef.current?.forward() }] : []),
                    ...(navigation.back || navigation.forward ? [{ kind: "divider" }] : []),
                    { kind: "action", icon: "plus", label: "New tab", shortcut: keys("Ctrl T"), onSelect: () => tabs.library() },
                    { kind: "action", icon: "close", label: "Close document", shortcut: keys("Ctrl W"), onSelect: () => void tabs.close(tabKey) },
                    { kind: "divider" },
                    { kind: "action", icon: "download", label: "Save a copy", shortcut: keys("Ctrl S"), onSelect: download },
                    { kind: "action", icon: "history", label: "Version history", onSelect: () => { setAiOpen(false); setHistoryOpen(true); } },
                    { kind: "action", icon: "print", label: "Print", shortcut: keys("Ctrl P"), onSelect: print },
                    { kind: "action", icon: "info", label: "Document info", onSelect: () => setDialog("info") },
                    { kind: "action", icon: "search", label: "Recognize text", onSelect: () => pageOcrRef.current?.retry() },
                    { kind: "divider" },
                    { kind: "toggle", icon: "moon", label: "PDF dark mode", checked: night, onSelect: () => setNightTo(!night) },
                    { kind: "toggle", icon: "book", label: "Study mode", checked: aiOpen && sidebarTab === "courses", onSelect: toggleStudyMode },
                    { kind: "action", icon: "expand", label: "Focus mode", shortcut: "F", onSelect: toggleFocus },
                  ] as MoreItem[])
                : []),
              { kind: "action", icon: "settings", label: "Settings", shortcut: keys("Ctrl ,"), onSelect: () => { setSettingsSection("General"); setDialog("settings"); } },
              { kind: "action", icon: "keyboard", label: "Keyboard shortcuts", shortcut: "?", onSelect: () => setDialog("shortcuts") },
              { kind: "action", icon: "info", label: "About studyGuide", onSelect: () => setDialog("about") },
            ]}
          />
        </div>
      </header>
      {phone && doc && !focus && (
        <PhoneToolsDock
          tools={TOOLS}
          tool={tool}
          contentEditing={contentEditing}
          open={phoneToolsOpen}
          onOpenChange={setPhoneToolsOpen}
          onTool={chooseTool}
          onSign={startSigning}
          onEdit={() => contentEditing ? leaveEditMode() : void chooseTool("select", true)}
        />
      )}
      {!focus && multipleTabs && <DocumentTabBar tabs={tabs} tabKey={tabKey} />}

      <div className="body" id="reader-panel" role={!focus && activeDocumentTab ? "tabpanel" : undefined}
        aria-labelledby={!focus && activeDocumentTab ? "selected-document-tab" : undefined}>
        {doc && (
          <Sidebar
            key={doc.pdf.loadingTask.docId}
            pdf={doc.pdf}
            page={page}
            rotation={rotation}
            onSelectPage={goTo}
            bookmarkedPages={markup.bookmarkedPages}
            onToggleBookmark={n => markupRef.current!.toggleBookmark(n)}
            draft={pageDraft}
            onDraft={setPageDraft}
            onImport={source => insertedPdfs.current.add(source)}
            onSaveDraft={download}
              onExportPages={exportPages}
            onOpenCopy={pageDraft?.copy ? () => {
              tabs.open([{ kind: "bytes", name: copyName, data: pageDraft.copy!, password: doc.password }]);
            } : undefined}
            onSelectDest={(dest) => linkRef.current!.goToDestination(dest as string)}
            tab={sidebarTab}
            onTab={setSidebarTab}
            courses={<StudyLibrary currentDocument={{ id: doc.id, name: doc.name }} canSaveCurrent={persistRef.current}
              onOpenDocument={openCourseDocument} onOpenLink={openCourseLink} onCourseChange={selectStudyCourse}
              onPickFolder={pickCourseFolder} onImportFolder={importFolderToCourse} onImportFiles={(files, courseId) => openFiles(files, courseId)} />}
            noteCount={markup.marks.filter((m) => m.type === "highlight").length}
            notes={
              <NotesPanel
                key={notesGeneration}
                state={markup}
                onExport={exportNotes}
                persisted={persistRef.current}
                onReveal={(id) => markupRef.current!.reveal(id)}
                  onNote={(id, note, html) => markupRef.current!.setNote(id, note, html)}
                  onRemove={(id) => markupRef.current!.remove(id)}
                  onDocNote={(note, html) => markupRef.current!.setDocNote(note, html)}
                  onAsk={(mark: Mark) => askAbout(mark.text, mark.page + 1)}
                  onDiscussNote={(text, notePage) => {
                    setPinned(null);
                    void openTextPassage({ text, page: notePage });
                  }}
                  onAskNote={(text, notePage) => askAbout(text, notePage)}
                  onNewNote={() => markupRef.current!.addStandaloneNote(page)}
                  onStandaloneNote={(id, note, html) => markupRef.current!.setStandaloneNote(id, note, html)}
                  onStandaloneTitle={(id, title) => markupRef.current!.setStandaloneTitle(id, title)}
                  onRemoveStandaloneNote={(id) => markupRef.current!.removeStandaloneNote(id)}


                onContinueDiscussion={continueDiscussion}
                onDeleteDiscussion={(id) => markupRef.current?.removeDiscussion(id)}
                onGoToPage={goTo}
              />
            }
          />
        )}
        {doc && sidebar && !focus && (
          <div className="panel-resizer left" role="separator" aria-orientation="vertical"
            aria-label="Resize document panel" onPointerDown={event => beginPanelResize("left", event)}
            onDoubleClick={() => { setSidebarWidth(264); writeSetting("studyguide:sidebar-width", "264"); }} />
        )}

        <main className="stage">
          {doc && numPages > 0 && <ReadingProgress page={page} numPages={numPages}
            estimatedMinutes={estimatedMinutesRemaining} avgMinutesPerPage={averageMinutesPerPage}
            readingWpm={readingWpm} targetWpm={targetWpm} standardMinutes={standardMinutesRemaining}
            baseline={!hasReading} wpmSource={reading?.wpmSource ?? null} />}
          <div ref={containerRef} className="viewer-container" tabIndex={-1}
            data-reading-progress={doc && numPages > 0 || undefined}
            onInput={event => {
              // Form values live in the PDF until a copy is saved. studyGuide only auto-saves its own markup.
              if ((event.target as HTMLElement).closest(".annotationLayer :is(input, textarea, select)")) markDirty();
            }}>
            <div ref={innerRef} className="pdfViewer" />
          </div>
          {contentEditing && doc && <ContentEditor key={doc.pdf.loadingTask.docId} ref={contentRef} nextSelection={nextSelection} pdf={doc.pdf} viewer={viewerRef.current!} bus={busRef.current!}
            imageDraft={imageDraft} setImageDraft={setImageDraft} onDirty={setEditorDirty} snapshot={async () => {
              if (doc.password || await doc.pdf.getPermissions() || (await doc.pdf.getSignatures())?.length) throw new Error("Editing requires an unsigned, unencrypted PDF.");
              const copy = await currentBytes(doc, []);
              if (!copy || docRef.current !== doc) throw new Error("The document changed. Try again.");
              return copy.bytes;
            }} apply={async (bytes, change) => {
              if (docRef.current !== doc) return false;
              const opened = await openBytes(doc.name, bytes, undefined, opening.current!.signal,
                undefined, { doc, change }, undefined, undefined, undefined, doc.sourcePathToken);
              if (!opened) return false;
              await persistEdit(doc, bytes, change);
              return true;
            }} />}
          {doc && <div className="page-text-status" role="status">{textStatus}{textStatus?.startsWith("Text unavailable") && <button onClick={() => pageOcrRef.current?.retry()}>Try again</button>}</div>}

          {doc && searchOpen && (
            <>
              <SearchBar result={find} recognizing={ocrPhase === "running"} onFind={runFind} onClose={closeSearch} />
              <SearchResults pdf={doc.pdf} controller={findRef.current!} bus={busRef.current!} onSelect={goTo} />
            </>
          )}

          {doc && !contentEditing && PALETTE[tool] && (
            <div className="color-pill" role="toolbar" aria-label="Annotation options">
              {tool === "ink" && (
                <select className="draw-tool" aria-label="Drawing tool" value={drawTool}
                  onChange={e => setDrawTool(e.target.value as typeof drawTool)}>
                  {["Pen", "Rectangle", "Oval", "Arrow"].map(name => <option key={name}>{name}</option>)}
                </select>
              )}
              {tool === "ink" && drawTool === "Pen" && (
                <select className="draw-tool" aria-label="Pen width" title="Pen width" defaultValue={markupRef.current?.penWidth ?? 1}
                  onChange={e => markupRef.current?.setPenWidth(Number(e.target.value))}>
                  <option value={1}>Thin</option>
                  <option value={3}>Medium</option>
                  <option value={6}>Thick</option>
                </select>
              )}
              <div className="color-options" role="radiogroup" aria-label="Color">
                {PALETTE[tool]!.map((c) => (
                  <button
                    key={c.hex}
                    className={colors[tool] === c.hex ? "on" : ""}
                    style={{ "--swatch": c.hex } as React.CSSProperties}
                    onClick={() => chooseColor(c.hex)}
                    title={c.name}
                    role="radio"
                    aria-checked={colors[tool] === c.hex}
                  />
                ))}
              </div>
              <span className="divider" />
              <button className="pill-btn" onClick={() => busRef.current!.dispatch("editingaction", { source: null, name: "undo" })} title={keys("Undo (Ctrl+Z)")}>
                <Icon name="undo" size={16} />
              </button>
              <button className="pill-done" onClick={() => chooseTool("select")}>Done</button>
            </div>
          )}

          {pinchZoom !== null && <div className="zoom-toast" aria-live="polite">{pinchZoom}%</div>}
          {doc && (
            <div className="pill" role="toolbar" aria-label="Navigation">
              <button className="pill-btn" onClick={() => goTo(page - 1)} disabled={page <= 1} title="Previous page">
                <Icon name="chevronUp" size={17} />
              </button>
              <form
                className="page-field"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = parseInt(pageInput, 10);
                  if (Number.isFinite(n)) goTo(n);
                  else setPageInput(String(page));
                  (document.activeElement as HTMLElement)?.blur();
                }}
              >
                <input
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
                  onFocus={(e) => e.target.select()}
                  onBlur={() => setPageInput(String(pageRef.current))}
                  style={{ width: `calc(${Math.max(2, String(numPages).length)}ch + 22px)` }}
                  aria-label="Page number"
                />
                <span className="page-total">of {numPages}</span>
              </form>
              <button className="pill-btn" onClick={() => goTo(page + 1)} disabled={page >= numPages} title="Next page">
                <Icon name="chevronDown" size={17} />
              </button>
              <span className="divider" />
              <ReadingPlayer pdf={doc.pdf} name={doc.name} page={page} numPages={numPages} onGoToPage={goTo} />
              <span className="divider" />
              <button className="pill-btn" onClick={() => zoom(-1)} title={keys("Zoom out (Ctrl −)")}>
                <Icon name="minus" size={17} />
              </button>
              <ZoomMenu scale={scale} onPick={setScaleValue} spread={spread} onToggleSpread={toggleSpread} />
              <button className="pill-btn" onClick={() => zoom(1)} title={keys("Zoom in (Ctrl +)")}>
                <Icon name="plus" size={17} />
              </button>
              <span className="divider wide-only" />
              <button className="pill-btn wide-only" onClick={rotate} title="Rotate (R)">
                <Icon name="rotate" size={17} />
              </button>
            </div>
          )}

          {selection && !noteBox && !highlightMenu && !quickPassage && (
            <SelectionPopover
              key={`${selection.page}:${selection.top}:${selection.text.slice(0, 40)}`}
              info={selection}
              stageWidth={stageWidth}
              stageHeight={stageHeight}
              colors={HIGHLIGHTS}
              current={highlightColor}
              onHighlight={(hex, note) => void quickHighlight(hex, note)}
              onAsk={() => { setPinned(null); askAbout(selection.text, selection.page); }}
              onQuickDiscuss={() => {
                setPinned(null);
                setQuickDiscussion(null);
                void openTextPassage({ text: selection.text, page: selection.page, range: selection.range,
                  anchor: { left: selection.left, right: selection.right, top: selection.top, bottom: selection.bottom } });
              }}
              onPin={() => setPinned(selection)}
              onDismiss={dismissSelection}
            />
          )}
          {imageMenu && (
            <ImageMenu
              x={imageMenu.x}
              y={imageMenu.y}
              stageWidth={stageWidth}
              href={imageMenu.target.href}
              onView={() => { setImageView(imageMenu.target); setImageMenu(null); }}
              onAsk={() => void askImageInChat(imageMenu.target)}
              onDiscuss={() => void discussImage(imageMenu.target)}
              onOpen={() => { window.open(imageMenu.target.href!, "_blank", "noopener"); setImageMenu(null); }}
            />
          )}
          {highlightMenu && menuMark && !noteBox && (
            <HighlightMenu
              rect={highlightMenu.rect}
              stageWidth={stageWidth}
              stageHeight={stageHeight}
              colors={HIGHLIGHTS}
              current={menuMark.color}
              hasNote={!!menuMark.note}
              onRecolor={(hex) => markupRef.current!.recolor(menuMark.id, hex)}
              onNote={() => {
                const r = highlightMenu.rect;
                setNoteBox({ markId: menuMark.id, anchor: { x: (r.left + r.right) / 2, top: r.top, bottom: r.bottom }, quote: menuMark.text, initial: menuMark.note });
                setHighlightMenu(null);
              }}
              onAsk={() => { askAbout(menuMark.text, menuMark.page + 1); setHighlightMenu(null); }}
              onQuickDiscuss={() => {
                const anchor = highlightMenu.rect;
                setQuickDiscussion(null);
                void openTextPassage({ text: menuMark.text, page: menuMark.page + 1, markId: menuMark.id, anchor });
                setHighlightMenu(null);
              }}
              onRemove={() => removeHighlight(menuMark.id)}
            />
          )}
          {noteBox && (
            <NoteBox
              key={noteBox.markId}
              anchor={noteBox.anchor}
              stageWidth={stageWidth}
              stageHeight={stageHeight}
              quote={noteBox.quote}
              initial={noteBox.initial}
              images={markup.noteImages?.[noteBox.markId]}
              onSave={(note) => markupRef.current!.setNote(noteBox.markId, note)}
              onImages={(images) => markupRef.current!.setNoteImages(noteBox.markId, images)}
              onClose={() => setNoteBox(null)}
            />
          )}

          {focus && (
            <button className="exit-focus" onClick={toggleFocus} title="Switch to reading mode" aria-label="Switch to reading mode">
              <Icon name="book" size={16} />
              <kbd>Esc</kbd>
            </button>
          )}
          {quickPassage && <QuickDiscuss
            key={quickDiscussion?.id ?? quickPassage.markId ?? `${quickPassage.page}:${quickPassage.text.slice(0, 40)}`}
            passage={quickPassage}
            initialTurns={quickDiscussion?.turns}
            stageWidth={stageWidth}
            stageHeight={stageHeight}
            onClose={() => {
              setQuickPassage(null);
              setQuickDiscussion(null);
              document.getSelection()?.removeAllRanges();
            }}
            onSaveDiscussion={(saved) => {
              void saveDiscussion(saved, quickDiscussion, quickPassage.range);
              setQuickPassage(null);
              setQuickDiscussion(null);
              document.getSelection()?.removeAllRanges();
            }} />}
        </main>

        {doc && historyOpen && !focus && <VersionHistoryPanel key={doc.sourceId ?? doc.id} id={doc.sourceId ?? doc.id}
          allowed={doc.historyAllowed} active={active}
          pending={changesForCopy(doc, dirty || markup.marks.some(mark => !keptOrganized || keptOrganized.has(mark.page)), organized)}
          canOpen={id => !tabs.all.some(t => t.contentId === id && t.dirty)}
          onOpen={(v, blob) => tabs.open([{ kind: "blob", name: v.name, blob }])}
          onDownload={(v, blob) => saveBlob(blob, v.name.replace(/\.pdf$/i, "") + ` (v${v.number}).pdf`)}
          onClose={() => setHistoryOpen(false)} />}
        {doc && aiOpen && !focus && (
          <div className="panel-resizer right" role="separator" aria-orientation="vertical"
            aria-label="Resize Ask AI panel" onPointerDown={event => beginPanelResize("right", event)}
            onDoubleClick={() => { setAiWidth(380); writeSetting("studyguide:ai-width", "380"); }} />
        )}
        {doc && aiOpen && !focus && (
          <AiPanel
            key={`${doc.sourceId ?? doc.id}:${doc.password ? 0 : chatGeneration}`}
            pdf={doc.pdf}
            docId={doc.sourceId ?? doc.id}
            persist={!doc.password}
            docName={doc.name}
            context={aiContext}
            onClearContext={() => setAiContext(null)}
            imageAttachment={imageAskAttachment}
            onClearImageAttachment={clearImageAskAttachment}
            onGoToPage={goTo}
            onSettings={() => setDialog("ai-settings")}
            onClose={() => setAiOpen(false)}
            course={studyCourse}
            studyPersist={persistRef.current}
            onRecognizeText={() => pageOcrRef.current?.retry()}
            currentPage={page}
            onOpenHistoryDocument={id => {
              void getRecent(id).then(file => {
                if (file) tabs.open([{ kind: "blob", name: file.name, blob: file.data, recentId: file.id }]);
                else setError("That document is no longer in Recent. Open the original file first.");
              }).catch(() => setError("Couldn't open that conversation's document."));
            }}
          />
        )}
      </div>

{!doc && <Welcome active={active} onOpenUrl={() => openUrlDialog()} onOpenRecent={file => tabs.open([{ kind: "blob", name: file.name, blob: file.data, recentId: file.id }])}
  onOpenCourseDocument={openCourseDocument}
  onImportToCourse={(courseId, files) => openFiles(files, courseId)}
  onImportUrlToCourse={courseId => openUrlDialog("", courseId)}
  onPickFolder={pickCourseFolder}
  onImportFolder={importFolderToCourse}
  onUpdateCourse={updateCourse}
  onOpenCourseLink={openCourseLink}
  onOpenSettings={() => { setSettingsSection("General"); setDialog("settings"); }}
        onQuickAdd={pickFile}
        onSample={() => tabs.open([{ kind: "sample", name: "studyGuide sample.pdf" }])} loading={loading} />}

      {loading && doc && <div className="loading-bar" />}


      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <Icon name="upload" size={30} />
            <p>Drop a PDF or link to open</p>
          </div>
        </div>
      )}

      {pending && (
        <PasswordDialog
          name={pending.name}
          error={pending.error}
          onSubmit={(pw) => openBytes(pending.name, pending.data, pw)}
          onCancel={() => { setPending(null); tabs.failed(tabKey); }}
        />
      )}
      {dialog === "info" && doc && <InfoDialog key={doc.pdf.loadingTask.docId} pdf={doc.pdf} name={doc.name} size={doc.size} onClose={() => setDialog(null)} />}
      {printCopy && <PrintDialog pdf={printCopy.pdf} currentPage={printCopy.page} name={printCopy.name}
        onPrint={() => { printPdfBytes(printCopy.bytes); setPrintCopy(null); }} onClose={() => setPrintCopy(null)} />}
      {dialog === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === "about" && <AboutDialog onClose={() => setDialog(null)} />}
      {(dialog === "settings" || dialog === "ai-settings") && <SettingsDialog initialSection={dialog === "ai-settings" ? "Ask AI" : settingsSection}
        theme={theme} onTheme={setThemeTo} night={night} onNight={setNightTo}
        scanLanguages={scanLanguages} onScanLanguages={next => {
          setScanLanguages(next);
          try { localStorage.setItem("studyguide:scan-language", next.join("+")); }
          catch { flash("Scan languages changed, but couldn't save the preference."); }
        }}
        wheelPaging={wheelPaging} onWheelPaging={(next) => {
          setWheelPaging(next);
          try { localStorage.setItem("studyguide:wheel-paging", next ? "1" : "0"); }
          catch { flash("Page scrolling changed, but couldn't save the preference."); }
        }}
        targetWpm={targetWpm} onTargetWpm={next => {
          const saved = normalizeTargetWpm(next);
          setTargetWpm(saved);
          if (!writeSetting("studyguide:target-wpm", String(saved))) flash("Target reading rate changed, but couldn't save the preference.");
        }}
        onOpenChangelog={() => setDialog("changelog")} onClose={() => setDialog(null)} />}
      {/* Closing goes back to Settings, where the changelog is opened from. */}
      {dialog === "changelog" && <ChangelogDialog onClose={() => setDialog("settings")} />}
      {dialog === "upgrade" && <ChangelogDialog upgradeNotes={upgradeNotes} onClose={() => setDialog(null)} />}
      {doc && imageView && <ImageViewer pdf={doc.pdf} target={imageView}
        onClose={() => { setImageView(null); setImageAssistant(null); setImageDiscussion(null); }}
        assistantOpen={!!imageAssistant}
        onAsk={openImageInChat}
        onDiscuss={selection => void openImageAssistant(selection, {
          left: window.innerWidth / 2 - 20, right: window.innerWidth / 2 + 20,
          top: window.innerHeight / 2 - 12, bottom: window.innerHeight / 2 + 12,
        })} />}
      {imageAssistant && createPortal(
        <div className="image-assistant-layer">
          <QuickDiscuss
            key={imageDiscussion?.id ?? `image:${imageAssistant.page}:${imageAssistant.image?.dataUrl.slice(0, 48) ?? ""}`}
            passage={imageAssistant}
            initialTurns={imageDiscussion?.turns}
            stageWidth={window.innerWidth}
            stageHeight={window.innerHeight}
            onClose={() => { setImageAssistant(null); setImageDiscussion(null); }}
            onSaveDiscussion={(saved) => {
              void saveDiscussion(saved, imageDiscussion);
              setImageAssistant(null);
              setImageDiscussion(null);
              document.getSelection()?.removeAllRanges();
            }} />
        </div>,
        document.body)}
      {dialog === "url" && <OpenUrlDialog key={linkDraft} initial={linkDraft} onClose={() => setDialog(null)} onSubmit={(url) => { setDialog(null); tabs.open([{ kind: "url", name: new URL(url).hostname, url, courseId: urlCourseId }]); }} />}
      {active && doc && !contentEditing && tool === "select" && !dialog && !signing && !imageView && !pending && viewerRef.current && busRef.current &&
        <SignatureFields key={doc.id} pdf={doc.pdf} viewer={viewerRef.current} bus={busRef.current}
          stampRects={stampRects} placing={!!pendingStamp} onSign={addSignature}
          onCapture={(pageNumber, field) => setSigning({ page: pageNumber, field })} />}
      {doc && signing && <SignatureDialog key={doc.id + ":" + signing.page} pdf={doc.pdf} pageNumber={signing.page}
        targets={signing.field ? [signing.field] : signatureTargets} onClose={() => setSigning(null)}
        onApprove={(image, rect, name) => addSignature(signing.page, image, rect, name)} />}
      {active && doc && !contentEditing && tool === "select" && !signing && !dialog && signatureTargets.length > 0 && !dismissedSignaturePages.includes(page) &&
        ((signatureTargets.length === 1 && signatureTargets[0].kind === "field") || signatureTargets.some(target => target.kind === "label")) &&
        <SignatureSuggestion key={doc.id + ":" + page + ":" + signatureTargets.length} targets={signatureTargets} page={page} placing={!!pendingStamp} onSign={(image, rect) => addSignature(page, image, rect)}
          onReview={startSigning} onDismiss={dismissSignatureSuggestion} />}

      {updateVersion && (
        <div className="update-card" role="status">
          <div>
            <strong>studyGuide {updateVersion} is ready</strong>
            <span>Restart to update. Installation on close follows your auto-update setting.</span>
          </div>
          <button
            className="btn primary"
            onClick={() => {
              window.studyGuideDesktop?.installUpdate();
            }}
          >
            Restart
          </button>
          <button className="pill-btn" onClick={() => setUpdateVersion(null)} aria-label="Later" title="Later">
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {active && doc && backHint && !toast && !error && !dialog && !pending && !signing && !imageView && !printCopy &&
        <div role="status"><button type="button" ref={backHintButton} className="toast link-return" onBlur={() => setBackHint(null)}
          onClick={() => navigationRef.current?.back()}><Icon name="chevronLeft" size={15} />{backHint}</button></div>}
      {(toast || error) && (
        <div className={`toast ${error ? "error" : ""}`} onClick={() => setError(null)}>
          {error ?? toast}
        </div>
      )}
      {payments.enabled && payments.ready && payments.locked && (
        <div className="subscription-lock-overlay">
          <PayPanel
            status={payments.status}
            detail={payments.detail}
            email={payments.email}
            reference={payments.reference}
            message={payments.message}
            busy={payments.busy}
            onPay={(plan, email) => void payments.pay(plan, email)}
            onRestore={(email, reference) => void payments.restore(email, reference)}
            onRemember={payments.remember}
            affiliateCode={payments.affiliateCode}
            onRememberAffiliate={payments.rememberAffiliate}
          />
        </div>
      )}
    </div>
  );
}

function IconButton({ icon, label, onClick, active }: { icon: IconName; label: string; onClick: () => void; active?: boolean }) {
  return (
    <button className={`icon-btn ${active ? "on" : ""}`} onClick={onClick} title={label} aria-label={label} aria-pressed={active}>
      <Icon name={icon} />
    </button>
  );
}
