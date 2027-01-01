export type DrawingShapeTool = "line" | "arrow" | "rectangle" | "circle" | "ellipse";
export type DrawingTool = "pencil" | "eraser" | "text" | DrawingShapeTool;
export type DrawingPoint = [number, number];

export const DRAWING_COLORS = [
  { name: "Black", value: "#151515" },
  { name: "Red", value: "#e5484d" },
  { name: "Blue", value: "#2f7cf6" },
  { name: "Green", value: "#2fa36b" },
] as const;

export const DRAWING_SIZES = [
  { name: "Small", value: 2.5, dot: 4 },
  { name: "Medium", value: 4, dot: 6 },
  { name: "Large", value: 7, dot: 9 },
] as const;

export type DrawingColor = (typeof DRAWING_COLORS)[number]["value"];
export type DrawingSize = (typeof DRAWING_SIZES)[number]["value"];

interface StrokeBase {
  color: string;
  width: number;
}

export type DrawingOperation =
  | (StrokeBase & { tool: "pencil" | "eraser"; points: DrawingPoint[] })
  | (StrokeBase & { tool: DrawingShapeTool; from: DrawingPoint; to: DrawingPoint })
  | { tool: "text"; color: string; at: DrawingPoint; text: string; fontSize: number };

export const ERASER_COLOR = "#ffffff";
export const DRAWING_TEXT_FONT = '"Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

export function strokeWidth(tool: DrawingTool, size: number) {
  return tool === "eraser" ? size * 3 : size;
}

export function textFontSize(size: DrawingSize) {
  if (size <= 2.5) return 18;
  if (size <= 4) return 24;
  return 36;
}

export function strokeColor(tool: DrawingTool, color: string) {
  return tool === "eraser" ? ERASER_COLOR : color;
}

export function isFreehand(tool: DrawingTool): tool is "pencil" | "eraser" {
  return tool === "pencil" || tool === "eraser";
}

export function isShapeTool(tool: DrawingTool): tool is DrawingShapeTool {
  return tool === "line" || tool === "arrow" || tool === "rectangle" || tool === "circle" || tool === "ellipse";
}

export function drawOperation(ctx: CanvasRenderingContext2D, op: DrawingOperation) {
  ctx.save();
  if (op.tool === "text") {
    ctx.fillStyle = op.color;
    ctx.font = `600 ${op.fontSize}px ${DRAWING_TEXT_FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(op.text, op.at[0], op.at[1]);
    ctx.restore();
    return;
  }

  ctx.strokeStyle = op.color;
  ctx.fillStyle = op.color;
  ctx.lineWidth = op.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if ("points" in op) {
    if (op.points.length === 1) {
      const [x, y] = op.points[0];
      ctx.beginPath();
      ctx.arc(x, y, op.width / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(op.points[0][0], op.points[0][1]);
    for (let index = 1; index < op.points.length; index += 1) {
      ctx.lineTo(op.points[index][0], op.points[index][1]);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  const [x1, y1] = op.from;
  const [x2, y2] = op.to;
  if (op.tool === "rectangle") {
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.restore();
    return;
  }

  if (op.tool === "circle" || op.tool === "ellipse") {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.abs(x2 - x1) / 2;
    const ry = Math.abs(y2 - y1) / 2;
    ctx.beginPath();
    if (op.tool === "circle") ctx.arc(cx, cy, Math.min(rx, ry), 0, Math.PI * 2);
    else ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const length = Math.hypot(x2 - x1, y2 - y1);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  if (op.tool === "arrow") {
    const head = Math.min(Math.max(10, op.width * 3), length * 0.55);
    const wing = Math.PI / 7;
    ctx.lineTo(x2 - head * 0.65 * Math.cos(angle), y2 - head * 0.65 * Math.sin(angle));
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2 - head * Math.cos(angle - wing), y2 - head * Math.sin(angle - wing));
    ctx.lineTo(x2 - head * Math.cos(angle + wing), y2 - head * Math.sin(angle + wing));
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  ctx.restore();
}
