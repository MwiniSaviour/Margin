import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Icon } from "./icons";
import { copyImage } from "./clipboard";
import type { PDFDocumentProxy } from "./pdf";
import type { ImageRegion } from "./nightImages";
import {
  cropCanvasToDataUrl,
  displayRectFor,
  isUsableRegion,
  normalizeRegion,
  type DisplayRect,
  type ImageSelection,
  type NormalizedRegion,
} from "./imageSelection";
import "./imageAssistant.css";

export interface ImageTarget {
  pageNumber: number;
  region: ImageRegion;
  rotation: number;
  /** The web address behind the image, if it has one (a link, or a converted webpage's original image). */
  href: string | null;
}

const MAX_CROP_SCALE = 8;
const MAX_CROP_PIXELS = 12_000_000;

/** Renders just the image's area of the page at high resolution. */
export async function renderRegion(pdf: PDFDocumentProxy, target: ImageTarget, signal: AbortSignal) {
  signal.throwIfAborted();
  const page = await pdf.getPage(target.pageNumber);
  signal.throwIfAborted();
  const rotation = (page.rotate + target.rotation) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const { region } = target;
  const sx = Math.floor(region.left * base.width);
  const sy = Math.floor(region.top * base.height);
  const sw = Math.max(1, Math.min(base.width - sx, Math.ceil(region.right * base.width) - sx));
  const sh = Math.max(1, Math.min(base.height - sy, Math.ceil(region.bottom * base.height) - sy));
  const scale = Math.min(MAX_CROP_SCALE, Math.sqrt(MAX_CROP_PIXELS / (sw * sh)));
  const width = Math.max(1, Math.floor(sw * scale));
  const height = Math.max(1, Math.floor(sh * scale));
  // Shifting the viewport, rather than rendering the full page, keeps the raster the size of the crop.
  const viewport = page.getViewport({ scale, rotation, offsetX: -sx * scale, offsetY: -sy * scale });
  const scratch = document.createElement("canvas");
  scratch.width = width;
  scratch.height = height;
  let task: ReturnType<typeof page.render> | undefined;
  const cancel = () => task?.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    task = page.render({ canvas: scratch, viewport });
    await task.promise;
    signal.throwIfAborted();
    const out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    out.getContext("2d")!.drawImage(scratch, 0, 0);
    return out;
  } finally {
    signal.removeEventListener("abort", cancel);
    scratch.width = 0;
    scratch.height = 0;
  }
}

export async function captureImageTargetSelection(pdf: PDFDocumentProxy, target: ImageTarget): Promise<ImageSelection> {
  const canvas = await renderRegion(pdf, target, new AbortController().signal);
  const region: NormalizedRegion = { left: 0, top: 0, right: 1, bottom: 1 };
  const selection = { dataUrl: cropCanvasToDataUrl(canvas, region), mime: "image/png" as const, pageNumber: target.pageNumber, region };
  canvas.width = canvas.height = 0;
  return selection;
}

/** A small menu next to a clicked image. */
export function ImageMenu({ x, y, stageWidth, href, onView, onAsk, onDiscuss, onOpen }: {
  x: number;
  y: number;
  stageWidth: number;
  href: string | null;
  onView: () => void;
  onAsk?: () => void;
  onDiscuss?: () => void;
  onOpen: () => void;
}) {
  const width = href ? 510 : 360;
  const left = Math.min(Math.max(8, x - width / 2), Math.max(8, stageWidth - width - 8));
  return (
    <div className="selection-popover" role="toolbar" aria-label="Image" style={{ left, top: Math.max(8, y - 54) }}>
      <div className="pop-row">
        <button className="pop-btn" onClick={onView} title="View larger in Margin">
          <Icon name="expand" size={15} /> View larger
        </button>
        {onAsk && (
          <button className="pop-btn" onClick={onAsk} title="Ask AI about this image">
            <Icon name="sparkle" size={15} /> Ask AI
          </button>
        )}
        {onDiscuss && (
          <button className="pop-btn" onClick={onDiscuss} title="Discuss this image">
            <Icon name="note" size={15} /> Discuss
          </button>
        )}
        {href && (
          <button className="pop-btn" onClick={onOpen} title={href}>
            <Icon name="link" size={15} /> Open in browser
          </button>
        )}
      </div>
    </div>
  );
}

interface ImageViewerProps {
  pdf: PDFDocumentProxy;
  target: ImageTarget;
  onClose: () => void;
  /** Ask about the selected part of the image (opens the caller's assistant surface). */
  onAsk?: (selection: ImageSelection) => void;
  /** Discuss the selected part of the image (opens the caller's assistant surface). */
  onDiscuss?: (selection: ImageSelection) => void;
  /** An assistant panel is open above the viewer: let it handle Escape first. */
  assistantOpen?: boolean;
}

const pointOnImage = (event: { clientX: number; clientY: number }, rect: DOMRect) => ({
  x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
  y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
});

/** A full-window view of one image: fit to the window, click to see it at full size. */
export function ImageViewer({ pdf, target, onClose, onAsk, onDiscuss, assistantOpen }: ImageViewerProps) {
  const holder = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<HTMLCanvasElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [actual, setActual] = useState(false);
  const [copy, setCopy] = useState<"idle" | "done" | "failed">("idle");
  const [selectMode, setSelectMode] = useState(false);
  const [selection, setSelection] = useState<{ region: NormalizedRegion; rect: DisplayRect } | null>(null);
  const [drag, setDrag] = useState<{ region: NormalizedRegion; rect: DisplayRect } | null>(null);
  const [cropError, setCropError] = useState("");
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const selectButton = useRef<HTMLButtonElement>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  useEffect(() => {
    const controller = new AbortController();
    renderRegion(pdf, target, controller.signal).then(setImage).catch(error => {
      if (controller.signal.aborted) return;
      console.warn("Image view render failed", error);
      setFailed(true);
    });
    return () => controller.abort();
  }, [pdf, target]);

  useEffect(() => () => { if (image) image.width = image.height = 0; }, [image]);

  useEffect(() => {
    const el = holder.current;
    if (!el || !image) return;
    image.className = "image-viewer-canvas";
    el.replaceChildren(image);
  }, [image]);

  useEffect(() => {
    setSelectMode(false);
    setSelection(null);
    setDrag(null);
    setCropError("");
    dragStart.current = null;
  }, [target]);

  const focusSelectButton = () => selectButton.current?.focus();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (assistantOpen) return;
      e.preventDefault();
      e.stopPropagation();
      if (dragStart.current || drag) {
        dragStart.current = null;
        setDrag(null);
        setSelection(null);
        setSelectMode(false);
        setCropError("");
        focusSelectButton();
        return;
      }
      if (selection) {
        setSelection(null);
        setSelectMode(false);
        setCropError("");
        focusSelectButton();
        return;
      }
      if (selectMode) {
        setSelectMode(false);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, drag, selection, selectMode, assistantOpen]);

  // A selection is stored in page coordinates; scrolling or resizing moves its on-screen outline.
  useEffect(() => {
    if (!image) return;
    const update = () => {
      const current = selectionRef.current;
      if (!current) return;
      const rect = image.getBoundingClientRect();
      if (rect.width && rect.height) setSelection({ region: current.region, rect: displayRectFor(current.region, rect) });
    };
    const stage = image.closest(".image-viewer-stage");
    stage?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      stage?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [image]);

  const toggleSelectMode = () => {
    setSelectMode(mode => !mode);
    setSelection(null);
    setDrag(null);
    setCropError("");
    dragStart.current = null;
  };

  const beginSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectMode || !image || event.button !== 0 || event.target !== image) return;
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const start = pointOnImage(event, rect);
    dragStart.current = start;
    setSelection(null);
    setCropError("");
    setDrag({ region: normalizeRegion(start, start), rect: displayRectFor(normalizeRegion(start, start), rect) });
    try { image.setPointerCapture(event.pointerId); } catch { /* The pointer may already be gone. */ }
    event.preventDefault();
  };

  const moveSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStart.current || !image) return;
    const rect = image.getBoundingClientRect();
    const region = normalizeRegion(dragStart.current, pointOnImage(event, rect));
    setDrag({ region, rect: displayRectFor(region, rect) });
  };

  const endSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStart.current || !image) return;
    const rect = image.getBoundingClientRect();
    const region = normalizeRegion(dragStart.current, pointOnImage(event, rect));
    dragStart.current = null;
    try { image.releasePointerCapture(event.pointerId); } catch { /* Nothing to release. */ }
    setDrag(null);
    setSelection(isUsableRegion(region) ? { region, rect: displayRectFor(region, rect) } : null);
  };

  const cancelDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStart.current) return;
    dragStart.current = null;
    try { image?.releasePointerCapture(event.pointerId); } catch { /* Nothing to release. */ }
    setDrag(null);
  };

  const cropSelection = (): ImageSelection | null => {
    if (!image || !selection) return null;
    try {
      return { dataUrl: cropCanvasToDataUrl(image, selection.region), mime: "image/png",
        pageNumber: target.pageNumber, region: selection.region };
    } catch {
      setCropError("The selected area couldn't be cropped. Try a larger selection.");
      return null;
    }
  };

  const useSelection = (handler?: (selection: ImageSelection) => void) => {
    const cropped = cropSelection();
    if (!cropped || !handler) return;
    handler(cropped);
    setSelection(null);
    setDrag(null);
    setSelectMode(false);
    setCropError("");
  };

  const copyImageToClipboard = () => {
    image?.toBlob(async (blob) => {
      if (!blob) {
        setCopy("failed");
        setTimeout(() => setCopy("idle"), 2500);
        return;
      }
      const ok = await copyImage(blob);
      setCopy(ok ? "done" : "failed");
      setTimeout(() => setCopy("idle"), ok ? 1500 : 2500);
    }, "image/png");
  };

  const live = drag ?? selection;
  const barWidth = 256;
  const barLeft = selection ? Math.min(Math.max(8, selection.rect.left), Math.max(8, window.innerWidth - barWidth - 8)) : 0;
  const barTop = selection ? (selection.rect.top - 48 >= 8 ? selection.rect.top - 48 : selection.rect.top + selection.rect.height + 8) : 0;

  return (
    <div className={`image-viewer${selectMode ? " selecting" : ""}`} role="dialog" aria-modal="true" aria-label="Image"
      onMouseDown={(e) => e.target === e.currentTarget && !selectMode && !live && onClose()}>
      <div className="image-viewer-bar">
        <button className="pop-btn icon-only image-viewer-close" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <Icon name="close" size={16} />
        </button>
        <span className="image-viewer-meta">Page {target.pageNumber}{image ? ` · ${image.width} × ${image.height}` : ""}</span>
        <div className="image-viewer-actions">
          <button ref={selectButton} className="pop-btn" onClick={toggleSelectMode} disabled={!image} aria-pressed={selectMode}
            title={selectMode ? "Cancel area selection" : "Select an area of the image"}>
            <Icon name={selectMode ? "close" : "grid"} size={15} /> {selectMode ? "Cancel selection" : "Select area"}
          </button>
          <button className="pop-btn" onClick={() => setActual(!actual)} disabled={!image}>
            <Icon name={actual ? "fitPage" : "plus"} size={15} /> {actual ? "Fit to window" : "Actual size"}
          </button>
          <button className="pop-btn" onClick={copyImageToClipboard} disabled={!image}>
            <Icon name={copy === "done" ? "check" : copy === "failed" ? "close" : "copy"} size={15} />{" "}
            {copy === "done" ? "Copied" : copy === "failed" ? "Copy failed" : "Copy image"}
          </button>
          {target.href && (
            <a className="pop-btn" href={target.href} target="_blank" rel="noreferrer" title={target.href}>
              <Icon name="link" size={15} /> Open in browser
            </a>
          )}
        </div>
      </div>
      <div className={`image-viewer-stage ${actual ? "actual" : ""}`}
        onMouseDown={(e) => e.target === e.currentTarget && !selectMode && !live && onClose()}>
        {failed ? <p className="image-viewer-msg">Couldn't show this image.</p> : !image && <p className="image-viewer-msg">Loading…</p>}
        <div ref={holder} className="image-viewer-holder"
          onClick={() => { if (!selectMode && !live && image) setActual(!actual); }}
          onPointerDown={beginSelection} onPointerMove={moveSelection} onPointerUp={endSelection} onPointerCancel={cancelDrag} />
        {selectMode && !live && <p className="image-selection-hint" role="status">Drag on the image to select an area. Esc cancels.</p>}
      </div>
      {live && (
        <div className="image-selection" aria-hidden="true"
          style={{ left: live.rect.left, top: live.rect.top, width: live.rect.width, height: live.rect.height }} />
      )}
      {selection && !drag && (onAsk || onDiscuss) && (
        <div className="image-selection-bar" role="toolbar" aria-label="Selected image area"
          style={{ left: barLeft, top: barTop }}>
          {onAsk && (
            <button className="pop-btn" autoFocus onClick={() => useSelection(onAsk)} title="Ask AI about this area">
              <Icon name="sparkle" size={15} /> Ask AI
            </button>
          )}
          {onDiscuss && (
            <button className="pop-btn" autoFocus={!onAsk} onClick={() => useSelection(onDiscuss)} title="Discuss this area">
              <Icon name="note" size={15} /> Discuss
            </button>
          )}
          <button className="pop-btn icon-only" aria-label="Clear selection" title="Clear selection (Esc)"
            onClick={() => { setSelection(null); setSelectMode(false); setCropError(""); focusSelectButton(); }}>
            <Icon name="close" size={15} />
          </button>
        </div>
      )}
      {cropError && <p className="image-selection-error" role="alert">{cropError}</p>}
    </div>
  );
}
