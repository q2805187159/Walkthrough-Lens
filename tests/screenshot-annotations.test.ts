import { describe, expect, it } from 'vitest';
import {
  annotationPoint,
  applyAnnotationOps,
  createAnnotationHistory,
  getMosaicBounds,
  mosaicPixels,
  type AnnotationOp,
} from '../src/media/screenshotAnnotations';

describe('screenshot annotation renderer', () => {
  it('renders new 12px mosaics and pink pen while retaining legacy appearance', () => {
    const pixels = new Uint8ClampedArray(12 * 12 * 4);
    for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) {
      pixels.set([x < 10 ? 100 : 200, 0, 0, 255], (y * 12 + x) * 4);
    }
    const mosaic = { type: 'mosaic', x: 0, y: 0, width: 12, height: 12, styleVersion: 2 } as AnnotationOp;
    expect(applyAnnotationOps(pixels, 12, 12, [mosaic])[0]).toBe(117);
    const pen = { type: 'pen', points: [{ x: 5, y: 5 }], styleVersion: 2 } as AnnotationOp;
    expect(Array.from(applyAnnotationOps(pixels, 12, 12, [pen]).slice((5 * 12 + 5) * 4, (5 * 12 + 5) * 4 + 4)))
      .toEqual([251, 113, 133, 255]);
  });
  it('mosaics 10 by 10 blocks using the mean of each block', () => {
    const pixels = new Uint8ClampedArray(12 * 10 * 4);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 12; x++) {
      const offset = (y * 12 + x) * 4;
      pixels[offset] = x < 10 ? 100 : 200;
      pixels[offset + 3] = 255;
    }
    const op: AnnotationOp = { type: 'mosaic', x: 0, y: 0, width: 12, height: 10 };
    const result = applyAnnotationOps(pixels, 12, 10, [op]);
    expect(result[0]).toBe(100);
    expect(result[10 * 4]).toBe(200);
  });
  it('clips out-of-bounds rectangles and applies later operations over earlier ones', () => {
    const pixels = new Uint8ClampedArray(4 * 4 * 4);
    const ops: AnnotationOp[] = [
      { type: 'rect', x: -2, y: -2, width: 4, height: 4 },
      { type: 'pen', points: [{ x: 0, y: 0 }, { x: 2, y: 2 }] },
    ];
    expect(applyAnnotationOps(pixels, 4, 4, ops)).toHaveLength(64);
  });
  it('draws arrowheads at the destination point', () => {
    const pixels = new Uint8ClampedArray(20 * 20 * 4);
    const result = applyAnnotationOps(pixels, 20, 20, [
      { type: 'arrow', x: 2, y: 10, width: 12, height: 0 },
    ]);
    expect(result[(10 * 20 + 14) * 4]).toBe(239);
    expect(result[(8 * 20 + 10) * 4]).toBe(239);
  });

  it('pixelates reversed selections, clipped partial blocks and only the selected region', () => {
    const width = 15;
    const height = 12;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        pixels.set([x, y, x + y, 255], (y * width + x) * 4);
      }
    }
    const result = applyAnnotationOps(pixels, width, height, [
      { type: 'mosaic', x: 13, y: 2, width: -20, height: 20 },
    ]);
    const at = (x: number, y: number) => Array.from(result.slice(
      (y * width + x) * 4, (y * width + x) * 4 + 4,
    ));
    expect(at(0, 2)).toEqual([5, 7, 11, 255]);
    expect(at(12, 11)).toEqual([11, 7, 18, 255]);
    expect(at(13, 11)).toEqual([13, 11, 24, 255]);
    expect(at(0, 1)).toEqual([0, 1, 1, 255]);
  });

  it('uses pixels from earlier strokes and paints a single-point brush stroke', () => {
    const pixels = new Uint8ClampedArray(12 * 12 * 4);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    const dot = { type: 'pen', points: [{ x: 5, y: 5 }] } satisfies AnnotationOp;
    const painted = applyAnnotationOps(pixels, 12, 12, [dot]);
    expect(painted[(5 * 12 + 5) * 4]).toBe(239);
    const result = applyAnnotationOps(pixels, 12, 12, [
      dot,
      { type: 'mosaic', x: 0, y: 0, width: 10, height: 10 },
    ]);
    expect(result[0]).toBeGreaterThan(0);
    expect(result[0]).toBe(result[(5 * 12 + 5) * 4]);
    expect(pixels[(5 * 12 + 5) * 4]).toBe(0);
  });

  it('uses identical block means for a selection preview and a saved mosaic', () => {
    const width = 15;
    const pixels = new Uint8ClampedArray(width * 10 * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([i % 83, 20, 30, 255], i);
    const operation = { type: 'mosaic', x: 5, y: 0, width: 12, height: 10 } satisfies AnnotationOp;
    const bounds = getMosaicBounds(operation, width, 10);
    expect(bounds).toEqual({ x: 5, y: 0, width: 10, height: 10 });
    if (!bounds) throw new Error('mosaic bounds missing');
    const region = new Uint8ClampedArray(bounds.width * bounds.height * 4);
    for (let row = 0; row < bounds.height; row++) {
      region.set(pixels.slice((row * width + bounds.x) * 4, (row + 1) * width * 4), row * bounds.width * 4);
    }
    const preview = mosaicPixels(region, bounds.width, bounds.height);
    const saved = applyAnnotationOps(pixels, width, 10, [operation]);
    expect(preview.slice(0, 4)).toEqual(saved.slice(5 * 4, 6 * 4));
    expect(preview.slice(-4)).toEqual(saved.slice(-4));
  });

  it('maps a CSS-scaled and offset canvas to natural pixel coordinates and clips captured drags', () => {
    const viewport = { left: 12, top: 25, width: 200, height: 100 };
    expect(annotationPoint(112, 50, viewport, 1600, 800)).toEqual({ x: 800, y: 200 });
    expect(annotationPoint(-50, 500, viewport, 1600, 800)).toEqual({ x: 0, y: 800 });
  });

  it('supports redact_solid, pin, and text annotation operations (V3 Phase 6)', () => {
    const width = 40;
    const height = 40;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([255, 255, 255, 255], i);

    const redacted = applyAnnotationOps(pixels, width, height, [
      { type: 'redact_solid', x: 5, y: 5, width: 10, height: 10 },
    ]);
    // Inside redacted block becomes solid dark #0F172A ([15, 23, 42, 255])
    expect(Array.from(redacted.slice((8 * width + 8) * 4, (8 * width + 8) * 4 + 4))).toEqual([
      15, 23, 42, 255,
    ]);
    // Outside remains white
    expect(Array.from(redacted.slice((2 * width + 2) * 4, (2 * width + 2) * 4 + 4))).toEqual([
      255, 255, 255, 255,
    ]);

    const pinned = applyAnnotationOps(pixels, width, height, [
      { type: 'pin', x: 20, y: 20, number: 1, color: '#2563EB' },
    ]);
    expect(Array.from(pinned.slice((20 * width + 20) * 4, (20 * width + 20) * 4 + 4))).toEqual([
      37, 99, 235, 255,
    ]);

    const texted = applyAnnotationOps(pixels, width, height, [
      { type: 'text', x: 10, y: 15, text: '重点', color: '#F59E0B' },
    ]);
    expect(Array.from(texted.slice((15 * width + 10) * 4, (15 * width + 10) * 4 + 4))).toEqual([
      245, 158, 11, 255,
    ]);
  });

  it('maintains undo and redo stack deterministically', () => {
    const op1: AnnotationOp = { type: 'rect', x: 1, y: 1, width: 5, height: 5 };
    const op2: AnnotationOp = { type: 'pin', x: 10, y: 10, number: 1 };
    const op3: AnnotationOp = { type: 'redact_solid', x: 2, y: 2, width: 8, height: 8 };
    const history = createAnnotationHistory([op1]);
    expect(history.canUndo).toBe(true);
    expect(history.canRedo).toBe(false);

    history.push(op2);
    expect(history.ops).toEqual([op1, op2]);
    history.undo();
    expect(history.ops).toEqual([op1]);
    expect(history.canRedo).toBe(true);
    history.redo();
    expect(history.ops).toEqual([op1, op2]);
    expect(history.canRedo).toBe(false);

    history.undo();
    history.push(op3); // branching clears redo stack
    expect(history.ops).toEqual([op1, op3]);
    expect(history.canRedo).toBe(false);
  });
});
