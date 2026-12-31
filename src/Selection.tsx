import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { keys } from "./platform";
import { copyText } from "./clipboard";
import type { PDFDocumentProxy } from "./pdf";
import { clipboardImages, imagesFromFiles } from "./noteImages";
import { imageFiles, registerImageDropTarget } from "./imageDropTarget";

export interface SelectionInfo {
  text: string;
  /** A copy of the selection, so it can be restored after the note field takes focus. */
  range: Range;
  page: number;
  /** Horizontal extent and top/bottom of the selection, relative to the stage. */
  left: number;
  right: number;
  x: number;
  top: number;
  bottom: number;
}

const POPOVER_H = 186;

/** Tracks the reader's text selection inside the document (hidden while the mouse is still dragging). */
export function useTextSelection(container: HTMLElement | null, enabled: boolean, pdf: PDFDocumentProxy | undefined) {
  const [info, setInfo] = useState<(SelectionInfo & { pdf: PDFDocumentProxy }) | null>(null);
  useEffect(() => {
    if (!enabled || !container || !pdf) {
      setInfo(null);
      return;
    }
    let frame = 0;
    let pointerDown = false;
    const update = () => {
      frame = 0;
      const selection = document.getSelection();
      if (pointerDown || !selection || selection.isCollapsed || !selection.rangeCount) return setInfo(null);
      const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
      if (!anchor || !container.contains(anchor) || !anchor.closest(".textLayer")) return setInfo(null);
      const text = selection.toString().replace(/\s+/g, " ").trim();
      const rects = [...selection.getRangeAt(0).getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (!text || !rects.length) return setInfo(null);
      const stage = (container.parentElement ?? container).getBoundingClientRect();
      const left = Math.min(...rects.map((r) => r.left));
      const right = Math.max(...rects.map((r) => r.right));
      setInfo({
        pdf,
        text,
        range: selection.getRangeAt(0).cloneRange(),
        page: Number((anchor.closest(".page") as HTMLElement | null)?.dataset.pageNumber) || 1,
        left: left - stage.left,
        right: right - stage.left,
        x: (left + right) / 2 - stage.left,
        top: Math.min(...rects.map((r) => r.top)) - stage.top,
        bottom: Math.max(...rects.map((r) => r.bottom)) - stage.top,
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button === 0) pointerDown = true;
      setInfo(null);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && pointerDown) { pointerDown = false; schedule(); }
    };
    const cancel = () => { pointerDown = false; schedule(); };
    const contextMenu = (e: MouseEvent) => {
      if (window.matchMedia?.("(pointer: coarse)").matches) e.preventDefault();
    };
    document.addEventListener("selectionchange", schedule);
    container.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchend", cancel);
    container.addEventListener("contextmenu", contextMenu);
    container.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", schedule);
      container.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchend", cancel);
      container.removeEventListener("contextmenu", contextMenu);
      container.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [container, enabled, pdf]);
  return info?.pdf === pdf ? info : null;
}

/** Places a floating card above (or, near the top edge, below) a selection, kept inside the stage. */
function place(info: { x: number; left?: number; right?: number; top: number; bottom: number }, width: number, height: number, stageWidth: number, stageHeight = 0) {
  const limitBottom = Math.max(8, stageHeight - height - 8);
  const clamp = (value: number) => Math.min(Math.max(8, value), Math.max(8, stageWidth - width - 8));
  const right = info.right ?? info.x;
  const leftEdge = info.left ?? info.x;
  const besideRight = right + 10 + width <= stageWidth - 8;
  const besideLeft = leftEdge - 10 - width >= 8;
  const left = clamp(besideRight ? right + 10 : besideLeft ? leftEdge - 10 - width : info.x - width / 2);
  const vertical = (info.top + info.bottom) / 2 - height / 2;
  const above = info.top - height - 10;
  const below = info.bottom + 10;
  const top = (besideRight || besideLeft) && vertical >= 8 && vertical <= limitBottom
    ? vertical
    : above >= 8 ? above : Math.min(below, limitBottom);
  return { left, top };
}

interface PopoverProps {
  info: SelectionInfo;
  stageWidth: number;
  stageHeight?: number;
  colors: { name: string; hex: string }[];
  current: string;
  /** Highlights the selection in a color, with the note typed so far (may be empty). */
  onHighlight: (hex: string, note: string) => void;
  onAsk: () => void;
  onQuickDiscuss: () => void;
  /** The note field took focus (which clears the page selection): keep the popover open. */
  onPin: () => void;
  onDismiss: () => void;
}

/** Shown as soon as text is selected: one-click colors, plus a note field that's ready to type in. */
export function SelectionPopover({ info, stageWidth, stageHeight = 0, colors, current, onHighlight, onAsk, onQuickDiscuss, onPin, onDismiss }: PopoverProps) {
  const [copy, setCopy] = useState<"idle" | "done" | "failed">("idle");
  const [note, setNote] = useState("");
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [note]);
  const width = Math.min(30 * colors.length + 290, Math.max(220, stageWidth - 16));
  return (
    <div
      className="selection-popover"
      role="dialog"
      aria-label="Selected text"
      style={place(info, width, stageWidth <= 480 ? 96 : POPOVER_H, stageWidth, stageHeight)}
      // Keep the text selection alive while clicking buttons (but let the note field take focus).
      onMouseDown={(e) => { if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault(); }}
    >
      <div className="pop-row" role="toolbar" aria-label="Highlight">
        {colors.map((c) => (
          <button
            key={c.hex}
            className={`swatch-btn ${c.hex === current ? "on" : ""}`}
            style={{ "--swatch": c.hex } as React.CSSProperties}
            title={`Highlight ${c.name.toLowerCase()}${c.hex === current ? " (H)" : ""}`}
            aria-label={`Highlight ${c.name.toLowerCase()}`}
            onClick={() => onHighlight(c.hex, note.trim())}
          />
        ))}
        <span className="divider" />
        <button className="pop-btn" onClick={onAsk} title="Ask AI about this passage" aria-label="Ask AI about this passage">
          <Icon name="sparkle" size={15} /> <span className="pop-label">Ask AI</span>
        </button>
        <button className="pop-btn" onClick={onQuickDiscuss} title="Discuss this passage here" aria-label="Discuss this passage">
          <Icon name="note" size={15} /> <span className="pop-label">Discuss</span>
        </button>
        <button
          className="pop-btn icon-only"
          title={copy === "done" ? "Copied" : copy === "failed" ? "Copy failed" : "Copy"}
          aria-label="Copy"
          onClick={async () => {
            const ok = await copyText(info.text);
            setCopy(ok ? "done" : "failed");
            setTimeout(() => setCopy("idle"), ok ? 1200 : 2500);
          }}
        >
          <Icon name={copy === "done" ? "check" : copy === "failed" ? "close" : "copy"} size={15} />
        </button>
      </div>
      <textarea
        ref={noteRef}
        className="pop-note"
        rows={1}
        value={note}
        placeholder="Add a note… (Enter to highlight)"
        aria-label="Note for this highlight"
        onFocus={onPin}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onHighlight(current, note.trim()); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDismiss(); }
        }}
      />
    </div>
  );
}

interface HighlightMenuProps {
  rect: { left: number; top: number; right: number; bottom: number };
  stageWidth: number;
  stageHeight?: number;
  colors: { name: string; hex: string }[];
  current: string;
  hasNote: boolean;
  onRecolor: (hex: string) => void;
  onNote: () => void;
  onAsk: () => void;
  onQuickDiscuss: () => void;
  onRemove: () => void;
}

/** Shown when clicking an existing highlight. */
export function HighlightMenu({ rect, stageWidth, stageHeight = 0, colors, current, hasNote, onRecolor, onNote, onAsk, onQuickDiscuss, onRemove }: HighlightMenuProps) {
  const width = 30 * colors.length + 380;
  const anchor = { x: (rect.left + rect.right) / 2, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
  return (
    <div className="selection-popover" role="toolbar" aria-label="Highlight" style={place(anchor, width, 44, stageWidth, stageHeight)}>
      <div className="pop-row">
        {colors.map((c) => (
          <button
            key={c.hex}
            className={`swatch-btn ${c.hex.toLowerCase() === current.toLowerCase() ? "on" : ""}`}
            style={{ "--swatch": c.hex } as React.CSSProperties}
            title={`Change to ${c.name.toLowerCase()}`}
            aria-label={`Change to ${c.name.toLowerCase()}`}
            onClick={() => onRecolor(c.hex)}
          />
        ))}
        <span className="divider" />
        <button className="pop-btn" onClick={onNote} title={hasNote ? "Edit note" : "Add a note"} aria-label={hasNote ? "Edit note" : "Add a note"}>
          <Icon name="note" size={15} /> <span className="pop-label">{hasNote ? "Edit note" : "Note"}</span>
        </button>
        <button className="pop-btn" onClick={onAsk} title="Ask AI about this highlight" aria-label="Ask AI about this highlight">
          <Icon name="sparkle" size={15} /> <span className="pop-label">Ask AI</span>
        </button>
        <button className="pop-btn" onClick={onQuickDiscuss} title="Discuss this highlight here" aria-label="Discuss this highlight">
          <Icon name="note" size={15} /> <span className="pop-label">Discuss</span>
        </button>
        <button className="pop-btn danger" onClick={onRemove} title="Remove highlight (Delete)" aria-label="Remove highlight">
          <Icon name="trash" size={15} /> <span className="pop-label">Remove</span>
        </button>
      </div>
    </div>
  );
}

interface NoteBoxProps {
  anchor: { x: number; top: number; bottom: number };
  stageWidth: number;
  stageHeight?: number;
  quote: string;
  initial: string;
  images: string[] | undefined;
  onSave: (note: string) => void;
  onImages: (images: string[]) => void;
  onClose: () => void;
}

/** A small floating box for writing the note attached to a highlight. */
export function NoteBox({ anchor, stageWidth, stageHeight = 0, quote, initial, images, onSave, onImages, onClose }: NoteBoxProps) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const addImages = async (files: File[]) => {
    const added = await imagesFromFiles(files);
    if (added.length) onImages([...(images ?? []), ...added].slice(0, 4));
  };
  const addImagesRef = useRef(addImages);
  addImagesRef.current = addImages;
  useEffect(() => registerImageDropTarget(ref.current, files => addImagesRef.current(files)), []);
  const save = () => {
    onSave(value.trim());
    onClose();
  };
  return (
    <div className="note-box" role="dialog" aria-label="Note" style={place(anchor, 320, 170, stageWidth, stageHeight)}>
      {quote && <blockquote>{quote.length > 140 ? quote.slice(0, 140) + "…" : quote}</blockquote>}
      <textarea
        ref={ref}
        value={value}
        placeholder="Add a note…"
        rows={3}
        onChange={(e) => setValue(e.target.value)}
        onPaste={(e) => {
          const files = clipboardImages(e.clipboardData);
          if (!files.length) return;
          e.preventDefault();
          e.stopPropagation();
          void addImages(files);
        }}
        onDrop={(e) => {
          const files = imageFiles(e.dataTransfer.files);
          if (!files.length) return;
          e.preventDefault();
          e.stopPropagation();
          void addImages(files);
        }}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
        }}
      />
      <div className="note-actions">
        <span className="hint">{keys("Ctrl+Enter to save")}</span>
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </div>
  );
}
