import type { AnnotationColor, AnnotationOp } from '../storage/db';

export type { AnnotationColor, AnnotationOp };

export const ANNOTATION_COLORS: ReadonlyArray<{ value: AnnotationColor; label: string }> = [
  { value: '#EF4444', label: '红' },
  { value: '#2563EB', label: '蓝' },
  { value: '#F59E0B', label: '琥珀' },
  { value: '#0F172A', label: '墨黑' },
];

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type Segment = [Point, Point];
type RegionOperation = Extract<AnnotationOp, { type: 'rect' | 'arrow' | 'mosaic' | 'redact_solid' }>;

const RED: readonly [number, number, number, number] = [239, 68, 68, 255];
const PINK: readonly [number, number, number, number] = [251, 113, 133, 255];
const SOLID_DARK: readonly [number, number, number, number] = [15, 23, 42, 255];

const COLOR_RGBA: Record<AnnotationColor, readonly [number, number, number, number]> = {
  '#EF4444': [239, 68, 68, 255],
  '#2563EB': [37, 99, 235, 255],
  '#F59E0B': [245, 158, 11, 255],
  '#0F172A': [15, 23, 42, 255],
};

function resolveRgba(
  operation: AnnotationOp,
): readonly [number, number, number, number] {
  if ('color' in operation && operation.color && COLOR_RGBA[operation.color]) {
    return COLOR_RGBA[operation.color];
  }
  if (operation.type === 'pen' && operation.styleVersion === 2) return PINK;
  if (operation.type === 'redact_solid') return SOLID_DARK;
  return RED;
}

function resolveCssColor(operation: AnnotationOp): string {
  if ('color' in operation && operation.color) return operation.color;
  if (operation.type === 'pen' && operation.styleVersion === 2) return '#FB7185';
  if (operation.type === 'redact_solid') return '#0F172A';
  return '#EF4444';
}

function clamp(value: number, extent: number): number {
  return Math.min(extent, Math.max(0, value));
}

export function annotationPoint(
  clientX: number,
  clientY: number,
  viewport: { left: number; top: number; width: number; height: number },
  width: number,
  height: number,
): Point {
  return {
    x: clamp(((clientX - viewport.left) * width) / Math.max(1, viewport.width), width),
    y: clamp(((clientY - viewport.top) * height) / Math.max(1, viewport.height), height),
  };
}

export function getMosaicBounds(operation: RegionOperation, width: number, height: number): Box | undefined {
  const x = clamp(Math.floor(Math.min(operation.x, operation.x + operation.width)), width);
  const y = clamp(Math.floor(Math.min(operation.y, operation.y + operation.height)), height);
  const right = clamp(Math.ceil(Math.max(operation.x, operation.x + operation.width)), width);
  const bottom = clamp(Math.ceil(Math.max(operation.y, operation.y + operation.height)), height);
  if (right > x && bottom > y) return { x, y, width: right - x, height: bottom - y };
  return undefined;
}

export interface AnnotationHistory {
  readonly ops: AnnotationOp[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  push(op: AnnotationOp): void;
  undo(): AnnotationOp | undefined;
  redo(): AnnotationOp | undefined;
  clear(): void;
  reset(initial: AnnotationOp[]): void;
}

export function createAnnotationHistory(initial: AnnotationOp[] = []): AnnotationHistory {
  let present: AnnotationOp[] = [...initial];
  let future: AnnotationOp[] = [];
  return {
    get ops() {
      return present;
    },
    get canUndo() {
      return present.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    push(op: AnnotationOp) {
      present = [...present, op];
      future = [];
    },
    undo() {
      if (present.length === 0) return undefined;
      const last = present[present.length - 1]!;
      present = present.slice(0, -1);
      future = [last, ...future];
      return last;
    },
    redo() {
      if (future.length === 0) return undefined;
      const [next, ...rest] = future;
      present = [...present, next!];
      future = rest;
      return next;
    },
    clear() {
      present = [];
      future = [];
    },
    reset(nextInitial: AnnotationOp[]) {
      present = [...nextInitial];
      future = [];
    },
  };
}

function pixelate(pixels: Uint8ClampedArray, stride: number, bounds: Box, block = 10): void {
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  for (let top = bounds.y; top < bottom; top += block) {
    for (let left = bounds.x; left < right; left += block) {
      const blockRight = Math.min(right, left + block);
      const blockBottom = Math.min(bottom, top + block);
      const count = (blockRight - left) * (blockBottom - top);
      const total = [0, 0, 0, 0];
      for (let y = top; y < blockBottom; y++) {
        for (let x = left; x < blockRight; x++) {
          const offset = (y * stride + x) * 4;
          for (let channel = 0; channel < 4; channel++) total[channel]! += pixels[offset + channel]!;
        }
      }
      const mean = total.map((value) => Math.round(value / count));
      for (let y = top; y < blockBottom; y++) {
        for (let x = left; x < blockRight; x++) pixels.set(mean, (y * stride + x) * 4);
      }
    }
  }
}

export function mosaicPixels(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  block = 10,
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(source);
  pixelate(pixels, width, { x: 0, y: 0, width, height }, block);
  return pixels;
}

function fillBoxPixels(
  pixels: Uint8ClampedArray,
  stride: number,
  bounds: Box,
  color: readonly [number, number, number, number],
): void {
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  for (let y = bounds.y; y < bottom; y++) {
    for (let x = bounds.x; x < right; x++) {
      pixels.set(color, (y * stride + x) * 4);
    }
  }
}

function fillCirclePixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  color: readonly [number, number, number, number],
): void {
  const minY = Math.max(0, Math.floor(cy - radius));
  const maxY = Math.min(height - 1, Math.ceil(cy + radius));
  const minX = Math.max(0, Math.floor(cx - radius));
  const maxX = Math.min(width - 1, Math.ceil(cx + radius));
  const r2 = radius * radius;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) {
        pixels.set(color, (y * width + x) * 4);
      }
    }
  }
}

function connectedSegments(points: Point[]): Segment[] {
  if (points.length === 1) return [[points[0]!, points[0]!]];
  return points.slice(1).map((point, index) => [points[index]!, point]);
}

function annotationSegments(operation: AnnotationOp): Segment[] {
  if (
    operation.type === 'mosaic' ||
    operation.type === 'redact_solid' ||
    operation.type === 'pin' ||
    operation.type === 'text'
  ) {
    return [];
  }
  if (operation.type === 'pen') return connectedSegments(operation.points);
  const start = { x: operation.x, y: operation.y };
  const end = { x: operation.x + operation.width, y: operation.y + operation.height };
  if (operation.type === 'rect') {
    return connectedSegments([start, { x: end.x, y: start.y }, end, { x: start.x, y: end.y }, start]);
  }
  const angle = Math.atan2(operation.height, operation.width);
  const length = Math.max(12, Math.min(25, Math.hypot(operation.width, operation.height) * 0.2));
  const wing = (direction: number) => ({
    x: end.x - length * Math.cos(angle + direction),
    y: end.y - length * Math.sin(angle + direction),
  });
  return [[start, end], [wing(-Math.PI / 6), end], [wing(Math.PI / 6), end]];
}

function paintSegments(
  pixels: Uint8ClampedArray,
  target: Box,
  segments: Segment[],
  radius: number,
  color: readonly number[] = RED,
): void {
  for (const [start, end] of segments) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
    for (let step = 0; step <= steps; step++) {
      const x = Math.round(start.x + (dx * step) / steps) - target.x;
      const y = Math.round(start.y + (dy * step) / steps) - target.y;
      for (let py = Math.max(0, y - radius); py <= Math.min(target.height - 1, y + radius); py++) {
        for (let px = Math.max(0, x - radius); px <= Math.min(target.width - 1, x + radius); px++) {
          if ((px - x) ** 2 + (py - y) ** 2 <= radius ** 2) {
            pixels.set(color, (py * target.width + px) * 4);
          }
        }
      }
    }
  }
}

function brushRadius(width: number, height: number, strokeWidth?: number): number {
  if (strokeWidth && strokeWidth > 0) return Math.max(1, Math.round(strokeWidth / 2));
  return Math.max(1, Math.round(Math.max(width, height) / 320));
}

function defaultLineWidth(width: number, height: number, strokeWidth?: number): number {
  if (strokeWidth && strokeWidth > 0) return strokeWidth;
  return Math.max(3, Math.round(Math.max(width, height) / 220));
}

export function applyAnnotationOps(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  operations: AnnotationOp[],
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(source);
  const imageBounds = { x: 0, y: 0, width, height };
  for (const operation of operations) {
    if (operation.type === 'mosaic') {
      const bounds = getMosaicBounds(operation, width, height);
      const block = operation.mosaicSize ?? (operation.styleVersion === 2 ? 12 : 10);
      if (bounds) pixelate(pixels, width, bounds, block);
    } else if (operation.type === 'redact_solid') {
      const bounds = getMosaicBounds(operation, width, height);
      if (bounds) fillBoxPixels(pixels, width, bounds, SOLID_DARK);
    } else if (operation.type === 'pin') {
      const radius = Math.max(6, Math.round(Math.max(width, height) / 48));
      fillCirclePixels(pixels, width, height, operation.x, operation.y, radius, resolveRgba(operation));
    } else if (operation.type === 'text') {
      const textWidth = Math.max(8, Math.min(width - Math.floor(operation.x), operation.text.length * 6));
      const box = getMosaicBounds(
        { type: 'rect', x: operation.x, y: operation.y, width: textWidth, height: 8 },
        width,
        height,
      );
      if (box) fillBoxPixels(pixels, width, box, resolveRgba(operation));
    } else {
      const strokeWidth = 'strokeWidth' in operation ? operation.strokeWidth : undefined;
      paintSegments(
        pixels,
        imageBounds,
        annotationSegments(operation),
        brushRadius(width, height, strokeWidth),
        resolveRgba(operation),
      );
    }
  }
  return pixels;
}

function drawFastMosaic(
  dest: CanvasRenderingContext2D,
  underlay: CanvasRenderingContext2D,
  bounds: Box,
  block: number,
): void {
  const smallW = Math.max(1, Math.round(bounds.width / block));
  const smallH = Math.max(1, Math.round(bounds.height / block));
  if (typeof OffscreenCanvas !== 'undefined') {
    const temp = new OffscreenCanvas(smallW, smallH);
    const tctx = temp.getContext('2d');
    if (tctx) {
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(
        underlay.canvas,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        0,
        0,
        smallW,
        smallH,
      );
      dest.save();
      dest.imageSmoothingEnabled = false;
      dest.drawImage(
        temp,
        0,
        0,
        smallW,
        smallH,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
      );
      dest.restore();
      return;
    }
  }
  const region = underlay.getImageData(bounds.x, bounds.y, bounds.width, bounds.height);
  pixelate(region.data, bounds.width, { x: 0, y: 0, width: bounds.width, height: bounds.height }, block);
  dest.putImageData(region, bounds.x, bounds.y);
}

function renderVectorOp(ctx: CanvasRenderingContext2D, operation: AnnotationOp): void {
  const { width, height } = ctx.canvas;
  const color = resolveCssColor(operation);
  const strokeWidth = 'strokeWidth' in operation ? operation.strokeWidth : undefined;
  const lineWidth = defaultLineWidth(width, height, strokeWidth);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (operation.type === 'redact_solid') {
    const bounds = getMosaicBounds(operation, width, height);
    if (bounds) {
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    }
  } else if (operation.type === 'rect') {
    const x = Math.min(operation.x, operation.x + operation.width);
    const y = Math.min(operation.y, operation.y + operation.height);
    const w = Math.abs(operation.width);
    const h = Math.abs(operation.height);
    const radius = Math.min(6, w / 4, h / 4);
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function' && radius >= 1) {
      ctx.roundRect(x, y, w, h, radius);
    } else {
      ctx.rect(x, y, w, h);
    }
    ctx.stroke();
  } else if (operation.type === 'arrow') {
    const startX = operation.x;
    const startY = operation.y;
    const endX = operation.x + operation.width;
    const endY = operation.y + operation.height;
    const angle = Math.atan2(operation.height, operation.width);
    const headLen = Math.max(12, Math.min(28, Math.hypot(operation.width, operation.height) * 0.22));
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(endX, endY);
    ctx.lineTo(endX - headLen * Math.cos(angle - Math.PI / 6), endY - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(endX - headLen * Math.cos(angle + Math.PI / 6), endY - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  } else if (operation.type === 'pen') {
    const pts = operation.points;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0]!.x, pts[0]!.y, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length - 1; i += 1) {
        const midX = (pts[i]!.x + pts[i + 1]!.x) / 2;
        const midY = (pts[i]!.y + pts[i + 1]!.y) / 2;
        ctx.quadraticCurveTo(pts[i]!.x, pts[i]!.y, midX, midY);
      }
      const last = pts[pts.length - 1]!;
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
  } else if (operation.type === 'pin') {
    const radius = Math.max(14, Math.round(Math.max(width, height) / 62));
    ctx.beginPath();
    ctx.arc(operation.x, operation.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = Math.max(2, Math.round(radius * 0.16));
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(radius * 1.05)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(operation.number), operation.x, operation.y + 1);
  } else if (operation.type === 'text') {
    const label = operation.text.trim();
    if (label) {
      const fontSize = Math.max(16, Math.round(Math.max(width, height) / 48));
      ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif`;
      ctx.textBaseline = 'top';
      ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.25));
      ctx.strokeStyle = '#FFFFFF';
      ctx.strokeText(label, operation.x, operation.y);
      ctx.fillStyle = color;
      ctx.fillText(label, operation.x, operation.y);
    }
  }

  ctx.restore();
}

export function drawAnnotation(
  overlay: CanvasRenderingContext2D,
  underlay: CanvasRenderingContext2D,
  operation: AnnotationOp,
  commit = false,
): void {
  const { width, height } = overlay.canvas;
  overlay.clearRect(0, 0, width, height);
  const destination = commit ? underlay : overlay;

  if (operation.type === 'mosaic') {
    const bounds = getMosaicBounds(operation, width, height);
    if (!bounds) return;
    const block = operation.mosaicSize ?? (operation.styleVersion === 2 ? 12 : 10);
    drawFastMosaic(destination, underlay, bounds, block);
    return;
  }

  renderVectorOp(destination, operation);
}
