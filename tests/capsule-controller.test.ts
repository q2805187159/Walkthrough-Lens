import { describe, expect, it, vi } from 'vitest';
import {
  CAPSULE_CSS,
  CAPSULE_POS_STORAGE_KEY,
  capsuleOpacity,
  clampPosition,
  createDrawingFadeController,
  dockEdgeForTop,
  formatElapsedMs,
  loadCapsulePosition,
  saveCapsulePosition,
  snapToViewportEdge,
  shortcutAction,
} from '../src/probe/capsule-ui';

describe('capsule timer and idle opacity', () => {
  it.each([
    [0, '00:00'],
    [9_999, '00:09'],
    [3_599_000, '59:59'],
    [3_600_000, '01:00:00'],
  ])('formats %i milliseconds as %s', (elapsed, expected) => {
    expect(formatElapsedMs(elapsed)).toBe(expected);
  });

  it('dims to 0.78 after three idle seconds and restores on hover or activity', () => {
    expect(capsuleOpacity(false, 10_000, 12_999)).toBe(1);
    expect(capsuleOpacity(false, 10_000, 13_000)).toBe(0.78);
    expect(capsuleOpacity(true, 10_000, 30_000)).toBe(1);
  });
});

describe('capsule position and hotkeys', () => {
  it('clamps dragged coordinates so the capsule remains inside the viewport', () => {
    expect(clampPosition({ left: -30, top: 900, width: 420, height: 60, viewportWidth: 1280, viewportHeight: 800 })).toEqual({
      left: 0,
      top: 740,
    });
    expect(clampPosition({ left: 1200, top: 10, width: 420, height: 60, viewportWidth: 1280, viewportHeight: 800 })).toEqual({
      left: 860,
      top: 10,
    });
  });

  it('snaps near all viewport edges within the magnetic threshold', () => {
    expect(snapToViewportEdge({ left: 18, top: 20, width: 420, height: 60, viewportWidth: 1280, viewportHeight: 800 })).toEqual({
      left: 0,
      top: 0,
    });
    expect(snapToViewportEdge({ left: 845, top: 720, width: 420, height: 60, viewportWidth: 1280, viewportHeight: 800 })).toEqual({
      left: 860,
      top: 740,
    });
  });

  it.each([
    ['v', false, 'mute'],
    ['m', false, 'mark'],
    ['d', false, 'draw'],
    ['d', true, 'draw-rectangle'],
    ['p', false, 'pause'],
    ['s', false, 'finish'],
  ] as const)('maps Alt+%s to %s', (key, shiftKey, expected) => {
    expect(shortcutAction({ altKey: true, shiftKey, key })).toBe(expected);
  });

  it('does not claim keys without Alt or unrelated Alt combinations', () => {
    expect(shortcutAction({ altKey: false, shiftKey: false, key: 'v' })).toBeUndefined();
    expect(shortcutAction({ altKey: true, shiftKey: false, key: 'x' })).toBeUndefined();
  });
});

describe('capsule stylesheet & V3 Phase 5 behaviors', () => {
  it('does not use rem-based lengths or percentage positioning', () => {
    expect(CAPSULE_CSS).not.toMatch(/\b\d*\.?\d+rem\b/i);
    expect(CAPSULE_CSS).not.toMatch(/(?:left|right|top|bottom|width|height)\s*:[^;]*%/i);
  });

  it('repositions paused badge below capsule when docked near top edge', () => {
    expect(dockEdgeForTop(0)).toBe('top');
    expect(dockEdgeForTop(35)).toBe('top');
    expect(dockEdgeForTop(36)).toBe('bottom');
    expect(dockEdgeForTop(400)).toBe('bottom');
    expect(CAPSULE_CSS).toContain('[data-dock="top"] .wl-paused-badge');
    expect(CAPSULE_CSS).toContain('bottom: -24px');
  });

  it('persists and restores clamped drag position via sessionStorage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    };
    saveCapsulePosition(storage, { left: 900, top: 650 });
    expect(store.has(CAPSULE_POS_STORAGE_KEY)).toBe(true);
    expect(loadCapsulePosition(storage, {
      width: 496,
      height: 50,
      viewportWidth: 1000,
      viewportHeight: 700,
    })).toEqual({ left: 504, top: 650 });
  });

  it('auto-exits drawing mode after 2.5s fadeout so page clicks are never hijacked', () => {
    vi.useFakeTimers();
    try {
      let drawing = true;
      let faded = false;
      const controller = createDrawingFadeController({
        setTimer: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
        clearTimer: (id) => globalThis.clearTimeout(id),
        onFadeComplete: () => {
          faded = true;
          drawing = false;
        },
      });
      controller.scheduleFade(2500);
      vi.advanceTimersByTime(2499);
      expect(drawing).toBe(true);
      expect(faded).toBe(false);
      vi.advanceTimersByTime(1);
      expect(faded).toBe(true);
      expect(drawing).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
