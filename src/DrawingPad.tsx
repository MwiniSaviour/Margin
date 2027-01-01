import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./icons";
import {
  DRAWING_COLORS,
  DRAWING_SIZES,
  drawOperation,
  isFreehand,
  isShapeTool,
  strokeColor,
  strokeWidth,
  textFontSize,
  type DrawingColor,
  type DrawingOperation,
  type DrawingPoint,
  type DrawingShapeTool,
  type DrawingSize,
  type DrawingTool,
} from "./drawingTools";

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_HISTORY = 40;
const CANVAS_WIDTH = 900;
const CANVAS_HEIGHT = 500;
const DEFAULT_SHAPE: DrawingShapeTool = "rectangle";

const SHAPE_DETAILS: Record<DrawingShapeTool, { label: string; icon: IconName }> = {
  line: { label: "Line", icon: "line" },
  arrow: { label: "Arrow", icon: "arrow" },
  rectangle: { label: "Rectangle", icon: "rectangle" },
  circle: { label: "Circle", icon: "circle" },
  ellipse: { label: "Ellipse", icon: "ellipse" },
};
const SHAPE_OPTIONS = (Object.keys(SHAPE_DETAILS) as DrawingShapeTool[]).map(id => ({ id, ...SHAPE_DETAILS[id] }));

interface BaseImage { image: HTMLImageElement }
interface DrawingState { base: BaseImage | null; operations: DrawingOperation[] }
interface TextDraft {
  at: DrawingPoint;
  value: string;
  color: string;
  fontSize: number;
  scale: number;
}
type OpenPicker = "shape" | "color" | null;

function loadImage(source: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Image load failed."));
    image.src = source;
  });
}

function drawScene(canvas: HTMLCanvasElement, state: DrawingState, preview: DrawingOperation | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (state.base) {
    const { image } = state.base;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (width && height) {
      const scale = Math.min(canvas.width / width, canvas.height / height);
      const drawWidth = width * scale;
      const drawHeight = height * scale;
      ctx.drawImage(image, (canvas.width - drawWidth) / 2, (canvas.height - drawHeight) / 2, drawWidth, drawHeight);
    }
  }
  ctx.restore();
  for (const operation of state.operations) drawOperation(ctx, operation);
  if (preview) drawOperation(ctx, preview);
}

function validShape(operation: DrawingOperation) {
  if ("points" in operation) return true;
  if (operation.tool === "text") return operation.text.trim().length > 0;
  if (operation.tool === "rectangle" || operation.tool === "circle" || operation.tool === "ellipse") {
    return Math.abs(operation.to[0] - operation.from[0]) >= 2 && Math.abs(operation.to[1] - operation.from[1]) >= 2;
  }
  return Math.hypot(operation.to[0] - operation.from[0], operation.to[1] - operation.from[1]) >= 2;
}

export function DrawingPad({ value, onChange, disabled }: {
  value?: string | null;
  onChange: (dataUrl: string | null) => void;
  disabled?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const drawingRef = useRef(false);
  const activePointerRef = useRef<number | null>(null);
  const stateRef = useRef<DrawingState>({ base: null, operations: [] });
  const pastRef = useRef<DrawingState[]>([]);
  const futureRef = useRef<DrawingState[]>([]);
  const previewRef = useRef<DrawingOperation | null>(null);
  const textDraftRef = useRef<TextDraft | null>(null);
  const lastEmittedRef = useRef<string | null | undefined>(undefined);
  const loadTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const [tool, setTool] = useState<DrawingTool>("pencil");
  const [shape, setShape] = useState<DrawingShapeTool>(DEFAULT_SHAPE);
  const [color, setColor] = useState<DrawingColor>(DRAWING_COLORS[0].value);
  const [size, setSize] = useState<DrawingSize>(DRAWING_SIZES[2].value);
  const [openPicker, setOpenPicker] = useState<OpenPicker>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [history, setHistory] = useState({ canUndo: false, canRedo: false });
  const [error, setError] = useState("");
  const activeColor = DRAWING_COLORS.find(option => option.value === color) ?? DRAWING_COLORS[0];
  const activeShape = SHAPE_DETAILS[shape];
  const editingText = textDraft !== null;

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas) drawScene(canvas, stateRef.current, previewRef.current);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (editingText) textInputRef.current?.focus();
  }, [editingText]);

  useEffect(() => {
    if (!disabled) return;
    setOpenPicker(null);
    if (textDraftRef.current) {
      textDraftRef.current = null;
      setTextDraft(null);
    }
  }, [disabled]);

  useEffect(() => {
    if (!openPicker) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-drawing-picker]")) return;
      setOpenPicker(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPicker(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openPicker]);

  function syncHistory() {
    setHistory({
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    });
  }

  function emit() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const state = stateRef.current;
    if (!state.base && state.operations.length === 0) {
      lastEmittedRef.current = null;
      onChange(null);
      return;
    }
    try {
      const dataUrl = canvas.toDataURL("image/png");
      lastEmittedRef.current = dataUrl;
      onChange(dataUrl);
    } catch {
      setError("The drawing could not be saved. Try again.");
    }
  }

  function record(next: DrawingState) {
    loadTokenRef.current += 1;
    pastRef.current = [...pastRef.current, stateRef.current].slice(-MAX_HISTORY);
    futureRef.current = [];
    stateRef.current = next;
    previewRef.current = null;
    redraw();
    syncHistory();
    emit();
  }

  useEffect(() => {
    if (value !== undefined && lastEmittedRef.current !== undefined && value === lastEmittedRef.current) return;
    const token = ++loadTokenRef.current;
    drawingRef.current = false;
    activePointerRef.current = null;
    previewRef.current = null;
    textDraftRef.current = null;
    setTextDraft(null);
    setOpenPicker(null);
    pastRef.current = [];
    futureRef.current = [];
    let cancelled = false;
    if (!value) {
      stateRef.current = { base: null, operations: [] };
      lastEmittedRef.current = null;
      redraw();
      syncHistory();
      setError("");
      return;
    }
    const requested = value;
    loadImage(requested).then(image => {
      if (cancelled || token !== loadTokenRef.current) return;
      stateRef.current = { base: { image }, operations: [] };
      lastEmittedRef.current = requested;
      redraw();
      syncHistory();
      setError("");
    }).catch(() => {
      if (!cancelled && token === loadTokenRef.current) {
        setError("That drawing could not be loaded. Try again or upload another image.");
      }
    });
    return () => { cancelled = true; };
  }, [value, redraw]);

  function point(event: React.PointerEvent<HTMLCanvasElement>): DrawingPoint {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * canvas.width / (bounds.width || 1);
    const y = (event.clientY - bounds.top) * canvas.height / (bounds.height || 1);
    return [
      Math.max(0, Math.min(canvas.width, x)),
      Math.max(0, Math.min(canvas.height, y)),
    ];
  }

  function start(event: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled || textDraftRef.current || drawingRef.current || event.button !== 0) return;
    const at = point(event);
    if (tool === "text") {
      event.preventDefault();
      const bounds = event.currentTarget.getBoundingClientRect();
      const scale = bounds.width > 0 ? bounds.width / CANVAS_WIDTH : 1;
      setError("");
      const draft: TextDraft = {
        at,
        value: "",
        color: strokeColor("text", color),
        fontSize: textFontSize(size),
        scale,
      };
      textDraftRef.current = draft;
      setTextDraft(draft);
      return;
    }
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    drawingRef.current = true;
    activePointerRef.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setError("");
    const width = strokeWidth(tool, size);
    const ink = strokeColor(tool, color);
    previewRef.current = isFreehand(tool)
      ? { tool, color: ink, width, points: [at] }
      : { tool, color: ink, width, from: at, to: at };
    redraw();
  }

  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current || disabled || event.pointerId !== activePointerRef.current) return;
    const operation = previewRef.current;
    if (!operation) return;
    const at = point(event);
    if ("points" in operation) operation.points.push(at);
    else if ("from" in operation) operation.to = at;
    redraw();
  }

  function finish(event: React.PointerEvent<HTMLCanvasElement>, commit: boolean) {
    if (!drawingRef.current || event.pointerId !== activePointerRef.current) return;
    drawingRef.current = false;
    activePointerRef.current = null;
    const canvas = canvasRef.current;
    if (canvas?.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    const operation = previewRef.current;
    previewRef.current = null;
    if (!commit || disabled || !operation || !validShape(operation)) {
      redraw();
      return;
    }
    record({ base: stateRef.current.base, operations: [...stateRef.current.operations, operation] });
  }

  function cancelStroke() {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    activePointerRef.current = null;
    previewRef.current = null;
    redraw();
  }

  function finishText(commit: boolean) {
    const draft = textDraftRef.current;
    if (!draft) return;
    textDraftRef.current = null;
    setTextDraft(null);
    if (!commit || disabled) return;
    const text = draft.value.trim();
    if (!text) return;
    record({
      base: stateRef.current.base,
      operations: [...stateRef.current.operations, {
        tool: "text",
        color: draft.color,
        at: draft.at,
        text,
        fontSize: draft.fontSize,
      }],
    });
  }

  function changeText(next: string) {
    const draft = textDraftRef.current;
    if (!draft) return;
    const updated = { ...draft, value: next };
    textDraftRef.current = updated;
    setTextDraft(updated);
  }

  function selectTool(next: DrawingTool) {
    if (disabled) return;
    if (next !== "text") finishText(true);
    setTool(next);
    setOpenPicker(null);
  }

  function selectShape(next: DrawingShapeTool) {
    if (disabled) return;
    finishText(true);
    setShape(next);
    setTool(next);
    setOpenPicker(null);
  }

  function selectColor(next: DrawingColor) {
    setColor(next);
    setOpenPicker(null);
  }

  function togglePicker(next: "shape" | "color") {
    if (disabled) return;
    setOpenPicker(current => current === next ? null : next);
  }

  function undo() {
    if (disabled || pastRef.current.length === 0) return;
    loadTokenRef.current += 1;
    const previous = pastRef.current[pastRef.current.length - 1];
    pastRef.current = pastRef.current.slice(0, -1);
    futureRef.current = [...futureRef.current, stateRef.current];
    stateRef.current = previous;
    previewRef.current = null;
    redraw();
    syncHistory();
    emit();
  }

  function redo() {
    if (disabled || futureRef.current.length === 0) return;
    loadTokenRef.current += 1;
    const next = futureRef.current[futureRef.current.length - 1];
    futureRef.current = futureRef.current.slice(0, -1);
    pastRef.current = [...pastRef.current, stateRef.current];
    stateRef.current = next;
    previewRef.current = null;
    redraw();
    syncHistory();
    emit();
  }

  function clear() {
    if (disabled) return;
    const state = stateRef.current;
    if (!state.base && state.operations.length === 0) return;
    record({ base: null, operations: [] });
  }

  async function upload(file?: File) {
    if (!file || disabled) return;
    setError("");
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setError("Choose a PNG, JPEG or WebP image.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError("Use an image smaller than 12 MB.");
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Read failed"));
        reader.onerror = () => reject(new Error("Read failed"));
        reader.readAsDataURL(file);
      });
      const image = await loadImage(dataUrl);
      if (!mountedRef.current || disabled) return;
      record({ base: { image }, operations: [] });
    } catch {
      if (mountedRef.current) setError("That image could not be read. Try another file.");
    }
  }

  return <div className="drawing-pad">
    <div className="drawing-pad-toolbar">
      <span>Draw your answer</span>
      <div className="drawing-pad-actions">
        <button type="button" className="link small drawing-pad-upload-link" disabled={disabled} onClick={() => uploadRef.current?.click()}>
          <Icon name="upload" size={13} /> Upload paper drawing
        </button>
      </div>
    </div>
    <div className="drawing-pad-board">
      <canvas
        ref={canvasRef}
        className="drawing-pad-canvas"
        width={CANVAS_WIDTH}
        height={CANVAS_HEIGHT}
        data-tool={tool}
        aria-label="Drawing answer canvas"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={event => finish(event, true)}
        onPointerCancel={event => finish(event, false)}
        onLostPointerCapture={cancelStroke}
      />
      {textDraft && <input
        ref={textInputRef}
        className="drawing-pad-text-input"
        type="text"
        aria-label="Label text"
        placeholder="Label"
        value={textDraft.value}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        style={{
          left: `${(textDraft.at[0] / CANVAS_WIDTH) * 100}%`,
          top: `${(textDraft.at[1] / CANVAS_HEIGHT) * 100}%`,
          color: textDraft.color,
          fontSize: `${textDraft.fontSize * textDraft.scale}px`,
        }}
        onChange={event => changeText(event.target.value)}
        onBlur={() => finishText(true)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            finishText(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finishText(false);
          }
        }}
      />}
      <div className="drawing-pad-dock" role="toolbar" aria-label="Drawing tools">
        <div className="drawing-dock-group" role="group" aria-label="Drawing tool">
          <button type="button" className="drawing-dock-btn" aria-label="Pencil" title="Pencil"
            aria-pressed={tool === "pencil"} disabled={disabled} onClick={() => selectTool("pencil")}>
            <Icon name="edit" size={16} />
          </button>
          <div className="drawing-picker" data-drawing-picker="shape">
            <button type="button" className="drawing-dock-btn drawing-picker-trigger"
              aria-label={`Shape: ${activeShape.label}`} title={`Shape: ${activeShape.label}`}
              aria-haspopup="true" aria-expanded={openPicker === "shape"} aria-pressed={isShapeTool(tool)}
              disabled={disabled} onClick={() => togglePicker("shape")}>
              <Icon name={activeShape.icon} size={16} />
              <Icon name="chevronDown" size={10} />
            </button>
            {openPicker === "shape" && <div className="drawing-popover drawing-shape-popover" role="group" aria-label="Choose shape">
              {SHAPE_OPTIONS.map(option => (
                <button key={option.id} type="button" className="drawing-dock-btn" aria-label={option.label}
                  title={option.label} aria-pressed={shape === option.id} disabled={disabled}
                  onClick={() => selectShape(option.id)}>
                  <Icon name={option.icon} size={16} />
                </button>
              ))}
            </div>}
          </div>
          <button type="button" className="drawing-dock-btn" aria-label="Text label" title="Add text label"
            aria-pressed={tool === "text"} disabled={disabled} onClick={() => selectTool("text")}>
            <Icon name="text" size={16} />
          </button>
          <button type="button" className="drawing-dock-btn" aria-label="Eraser" title="Eraser"
            aria-pressed={tool === "eraser"} disabled={disabled} onClick={() => selectTool("eraser")}>
            <Icon name="eraser" size={16} />
          </button>
        </div>
        <span className="drawing-dock-divider" aria-hidden="true" />
        <div className="drawing-dock-group" role="group" aria-label="Color">
          <div className="drawing-picker" data-drawing-picker="color">
            <button type="button" className="drawing-dock-btn drawing-picker-trigger"
              aria-label={`Color: ${activeColor.name}`} title={`Color: ${activeColor.name}`}
              aria-haspopup="true" aria-expanded={openPicker === "color"}
              disabled={disabled} onClick={() => togglePicker("color")}>
              <span className="drawing-color-swatch" style={{ background: activeColor.value }} aria-hidden="true" />
              <Icon name="chevronDown" size={10} />
            </button>
            {openPicker === "color" && <div className="drawing-popover drawing-color-popover" role="group" aria-label="Choose color">
              {DRAWING_COLORS.map(option => (
                <button key={option.value} type="button" className="drawing-color-btn" aria-label={option.name}
                  title={`${option.name} ink`} aria-pressed={color === option.value} disabled={disabled}
                  style={{ background: option.value }} onClick={() => selectColor(option.value)} />
              ))}
            </div>}
          </div>
        </div>
        <span className="drawing-dock-divider" aria-hidden="true" />
        <div className="drawing-dock-group drawing-size-group" role="group" aria-label="Stroke size">
          {DRAWING_SIZES.map(option => (
            <button key={option.value} type="button" className="drawing-dock-btn drawing-size-btn" aria-label={option.name}
              title={`${option.name} stroke`} aria-pressed={size === option.value} disabled={disabled}
              onClick={() => setSize(option.value)}>
              <span className="drawing-size-dot" style={{ width: option.dot, height: option.dot }} aria-hidden="true" />
            </button>
          ))}
        </div>
        <span className="drawing-dock-divider" aria-hidden="true" />
        <div className="drawing-dock-group" role="group" aria-label="Drawing history">
          <button type="button" className="drawing-dock-btn" aria-label="Undo" title="Undo"
            disabled={disabled || !history.canUndo} onClick={undo}>
            <Icon name="undo" size={16} />
          </button>
          <button type="button" className="drawing-dock-btn" aria-label="Redo" title="Redo"
            disabled={disabled || !history.canRedo} onClick={redo}>
            <Icon name="redo" size={16} />
          </button>
          <button type="button" className="drawing-dock-btn" aria-label="Clear drawing" title="Clear drawing"
            disabled={disabled} onClick={clear}>
            <Icon name="trash" size={16} />
            <span className="drawing-dock-sr">Clear drawing</span>
          </button>
        </div>
      </div>
    </div>
    <input
      ref={uploadRef}
      className="drawing-pad-upload"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      aria-label="Upload drawing image"
      disabled={disabled}
      onChange={event => {
        void upload(event.target.files?.[0]);
        event.target.value = "";
      }}
    />
    <p className="drawing-pad-hint">Draw with a mouse, touchscreen or stylus, add labels, or upload a photo of work done on paper.</p>
    {error && <p className="drawing-pad-error" role="alert">{error}</p>}
  </div>;
}
