import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import type { CapturedEvent } from '../src/types/schema';
import {
  extractSessionKeyframes,
  extractVisualAnchor,
  frameDifferenceRatio,
  isSceneChange,
  keyframeBudgetForDuration,
  mapWallTimestampToMedia,
  selectKeyframeTimestamps,
} from '../src/media/keyframeExtractor';
import { calculateContactSheetLayout } from '../src/media/contactSheet';
import type { MediaChunkRecord, ScreenshotRecord, Storage } from '../src/storage/db';
import type { WalkthroughSession } from '../src/types/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000001';

function event(
  kind: CapturedEvent['kind'],
  timestampMs: number,
  index: number,
): CapturedEvent {
  return {
    id: `0190a5e6-0000-7000-8000-${String(index).padStart(12, '0')}`,
    sessionId,
    timestampMs,
    kind,
  };
}

describe('selectKeyframeTimestamps', () => {
  it('keeps manual, error, and core interactions regardless of speech, and merges candidates within 1000ms', () => {
    const timestamps = selectKeyframeTimestamps({
      durationMs: 120_000,
      mode: 'tab',
      events: [
        event('manual_mark', 10_000, 1),
        event('annotation_draw', 10_900, 2),
        event('console_error', 20_000, 3),
        event('click', 30_000, 4),
        event('click', 40_000, 5),
      ],
      segments: [{ startMs: 39_000, endMs: 42_000, text: '按钮没有响应' }],
    });

    expect(timestamps).toEqual([10_000, 20_000, 30_000, 40_000]);
  });

  it('captures silent clicks in tab mode with zero transcripts', () => {
    const timestamps = selectKeyframeTimestamps({
      durationMs: 15_000,
      mode: 'tab',
      events: [
        event('click', 2_000, 1),
        event('click', 5_000, 2),
        event('click', 8_000, 3),
        event('click', 12_000, 4),
      ],
      segments: [],
    });
    expect(timestamps).toEqual([2_000, 5_000, 8_000, 12_000]);
  });

  it('uses adaptive keyframe budget for short/medium/long recordings', () => {
    expect(keyframeBudgetForDuration(15_000)).toBe(8);
    expect(keyframeBudgetForDuration(30_000)).toBe(8);
    expect(keyframeBudgetForDuration(120_000)).toBe(16);
    expect(keyframeBudgetForDuration(300_000)).toBe(24);
    const clicks = Array.from({ length: 6 }, (_, i) => event('click', (i + 1) * 2_000, i + 1));
    expect(selectKeyframeTimestamps({ durationMs: 15_000, mode: 'tab', events: clicks, segments: [] })).toHaveLength(6);
  });

  it('considers scene changes and speech midpoints for both desktop and tab recordings', () => {
    const input = {
      durationMs: 120_000,
      events: [] as CapturedEvent[],
      segments: [{ startMs: 59_000, endMs: 61_000, text: '切换窗口看这个面板' }],
      sceneChangeTimestampsMs: [70_000],
    };

    expect(selectKeyframeTimestamps({ ...input, mode: 'screen' })).toEqual([
      60_000, 70_000,
    ]);
    expect(selectKeyframeTimestamps({ ...input, mode: 'tab' })).toEqual([
      60_000, 70_000,
    ]);
  });

  it('spreads the adaptive budget over the recording and keeps late evidence', () => {
    const timestamps = selectKeyframeTimestamps({
      durationMs: 120_000,
      mode: 'screen',
      events: [event('manual_mark', 119_000, 15), event('network_error', 92_000, 16)],
      segments: [],
      sceneChangeTimestampsMs: Array.from(
        { length: 40 },
        (_, index) => 2500 * (index + 1),
      ),
    });
    expect(timestamps).toHaveLength(16);
    expect(timestamps).toContain(100_000);
    expect(timestamps).toContain(119_000);
    expect(timestamps).toContain(92_000);
  });

  it('limits the density of automatic errors while still keeping every distinct manual mark', () => {
    const errors = Array.from({ length: 20 }, (_, index) =>
      event('console_error', index * 3000, index + 1),
    );
    const marks = Array.from({ length: 18 }, (_, index) =>
      event('manual_mark', 1100 + index * 3000, index + 21),
    );
    const base = { durationMs: 60_000, mode: 'tab' as const, segments: [] };
    expect(selectKeyframeTimestamps({ ...base, events: errors })).toHaveLength(16);
    expect(selectKeyframeTimestamps({ ...base, events: [...errors, ...marks] })).toEqual(
      marks.map(({ timestampMs }) => timestampMs),
    );
  });
});

describe('clean watermark-free screenshot generation and visual anchors', () => {
  it('extracts visualAnchor from click event with normalized coordinates and box', () => {
    const clickEvt: CapturedEvent = {
      ...event('click', 4000, 1),
      coords: { x: 640, y: 360, viewportW: 1280, viewportH: 720, nx: 0.5, ny: 0.5, dpr: 2 },
      target: {
        tag: 'button',
        textSnippet: '提交订单',
        boundingBox: {
          x: 600,
          y: 340,
          width: 80,
          height: 40,
          norm: { x: 0.46875, y: 0.4722, w: 0.0625, h: 0.0555 },
        },
      },
    };
    expect(extractVisualAnchor(clickEvt)).toEqual({
      nx: 0.5,
      ny: 0.5,
      box: { x: 0.46875, y: 0.4722, w: 0.0625, h: 0.0555 },
      label: '提交订单',
      actionKind: 'click',
    });
  });

  it('produces cleanWebp, compressed, visualAnchor, and eventId without drawing watermarks or red circles', async () => {
    const fillText = vi.fn();
    const arc = vi.fn();
    const strokeRect = vi.fn();
    const fillRect = vi.fn();
    class FakeCanvas {
      constructor(public width: number, public height: number) {}
      getContext() {
        return {
          drawImage: vi.fn(),
          getImageData: vi.fn(() => {
            // Varied grayscale pixels so variance >= 8
            const data = new Uint8ClampedArray(96 * 54 * 4);
            for (let i = 0; i < data.length; i += 4) {
              const v = (i / 4) % 2 === 0 ? 30 : 210;
              data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
            }
            return { data };
          }),
          fillText,
          arc,
          strokeRect,
          fillRect,
          measureText: () => ({ width: 40 }),
        };
      }
      convertToBlob({ type }: { type: string }) {
        return Promise.resolve(new Blob([`blob:${type}:${this.width}x${this.height}`], { type }));
      }
    }
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    try {
      const clickEvt: CapturedEvent = {
        ...event('click', 2000, 1),
        coords: { x: 320, y: 180, viewportW: 1280, viewportH: 720, nx: 0.25, ny: 0.25 },
        target: { tag: 'button', textSnippet: '保存' },
      };
      const mediaChunk: MediaChunkRecord = {
        sessionId, track: 'av', seq: 0, blob: new Blob(['video']), timestampMs: 6000,
      };
      const storage = {
        db: {
          getAllFromIndex: vi.fn(async (store: string) => (store === 'mediaChunks' ? [mediaChunk] : [])),
          put: vi.fn(),
        },
      } as unknown as Storage;
      const session: WalkthroughSession = {
        id: sessionId,
        title: 'Clean Frame Test',
        mode: 'tab',
        outputTemplateId: 'builtin:walkthrough-review',
        userGoalPrompt: '',
        pageContext: {
          url: 'https://example.test/',
          title: 'Example',
          viewport: { width: 1280, height: 720 },
          userAgent: 'test',
          frameworkDetected: 'unknown',
        },
        startedAt: 1000,
        endedAt: 6000,
        durationMs: 5000,
        status: 'ready',
      };
      const frames = await extractSessionKeyframes(storage, session, [clickEvt], [], {
        createReader: async () => ({
          durationMs: 5000,
          readAt: async () => ({ source: {} as CanvasImageSource, width: 1920, height: 1080 }),
          close: vi.fn(),
        }),
      });
      expect(frames).toHaveLength(1);
      expect(frames[0]?.cleanWebp).toBeInstanceOf(Blob);
      expect(frames[0]?.compressed).toBeInstanceOf(Blob);
      expect(frames[0]?.eventId).toBe(clickEvt.id);
      expect(frames[0]?.visualAnchor).toEqual({
        nx: 0.25,
        ny: 0.25,
        label: '保存',
        actionKind: 'click',
      });
      // Zero burned watermark or red circle calls
      expect(fillText).not.toHaveBeenCalled();
      expect(arc).not.toHaveBeenCalled();
      expect(strokeRect).not.toHaveBeenCalled();
      expect(fillRect).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('frameDifferenceRatio', () => {
  it('compares the fraction of pixels whose RGB change crosses the threshold', () => {
    const first = new Uint8ClampedArray([
      10, 10, 10, 255, 10, 10, 10, 255, 10, 10, 10, 255, 10, 10, 10, 255,
    ]);
    const second = new Uint8ClampedArray([
      10, 10, 10, 255, 10, 10, 10, 255, 10, 10, 10, 255, 80, 10, 10, 255,
    ]);

    expect(frameDifferenceRatio(first, second)).toBe(0.25);
    expect(isSceneChange(first, second, 0.2)).toBe(true);
    expect(isSceneChange(first, second, 0.3)).toBe(false);
  });
});

describe('mapWallTimestampToMedia', () => {
  it('uses explicit pause windows even if no timer chunks were emitted around the pause', () => {
    expect(
      mapWallTimestampToMedia(7000, [], 9000, 10_000, [{ startMs: 4000, endMs: 6000 }]),
    ).toBe(5000);
    expect(
      mapWallTimestampToMedia(5000, [], 9000, 10_000, [{ startMs: 4000, endMs: 6000 }]),
    ).toBe(4000);
  });
  it('removes paused wall-clock gaps using the stored chunk timestamps', () => {
    const chunks: MediaChunkRecord[] = [
      { sessionId, track: 'av', seq: 0, blob: new Blob(), timestampMs: 6_000 },
      { sessionId, track: 'av', seq: 1, blob: new Blob(), timestampMs: 11_000 },
      { sessionId, track: 'av', seq: 2, blob: new Blob(), timestampMs: 41_000 },
      { sessionId, track: 'av', seq: 3, blob: new Blob(), timestampMs: 46_000 },
    ];

    expect(mapWallTimestampToMedia(9_000, chunks, 1_000, 20_000)).toBe(9_000);
    expect(mapWallTimestampToMedia(20_000, chunks, 1_000, 20_000)).toBe(10_000);
    expect(mapWallTimestampToMedia(42_000, chunks, 1_000, 20_000)).toBe(17_000);
  });
});

describe('extractSessionKeyframes', () => {
  it('returns generated records without publishing partial results to IndexedDB', async () => {
    const frame = {
      id: 'frame-1',
      sessionId,
      timestampMs: 1000,
      original: new Blob(['raw']),
      compressed: new Blob(['annotated']),
      width: 640,
      height: 360,
      mimeType: 'image/png',
      frameNumber: 1,
      generatedKeyframe: true,
    } satisfies ScreenshotRecord;
    const mediaChunk: MediaChunkRecord = {
      sessionId,
      track: 'av',
      seq: 0,
      blob: new Blob(['video']),
      timestampMs: 6000,
    };
    const put = vi.fn();
    const storage = {
      db: {
        getAllFromIndex: vi.fn(async () => [mediaChunk]),
        put,
      },
    } as unknown as Storage;
    const session = {
      id: sessionId,
      title: 'Test session',
      mode: 'tab',
      outputTemplateId: 'builtin:walkthrough-review',
      userGoalPrompt: '',
      pageContext: {
        url: 'https://example.test/',
        title: 'Example',
        viewport: { width: 1280, height: 720 },
        userAgent: 'test',
        frameworkDetected: 'unknown',
      },
      startedAt: 1000,
      endedAt: 6000,
      durationMs: 5000,
      status: 'ready',
    } satisfies WalkthroughSession;

    const frames = await extractSessionKeyframes(
      storage,
      session,
      [event('manual_mark', 1000, 1)],
      [],
      {
        createReader: async () => ({
          durationMs: 5000,
          readAt: async () => ({
            source: {} as CanvasImageSource,
            width: 640,
            height: 360,
          }),
          close: vi.fn(),
        }),
        renderFrame: async () => frame,
      },
    );

    expect(frames).toEqual([frame]);
    expect(put).not.toHaveBeenCalled();

    const abort = new AbortController();
    const close = vi.fn();
    const renderAfterStop = vi.fn(async () => frame);
    await expect(extractSessionKeyframes(storage, session, [event('manual_mark', 1000, 1)], [], {
      signal: abort.signal,
      createReader: async () => ({
        durationMs: 5000,
        readAt: async () => {
          abort.abort();
          return { source: {} as CanvasImageSource, width: 640, height: 360 };
        },
        close,
      }),
      renderFrame: renderAfterStop,
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(renderAfterStop).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('calculateContactSheetLayout', () => {
  const frames = Array.from({ length: 6 }, (_, index) => ({
    frameNumber: index + 1,
    timestampMs: index * 10_000,
    width: 1280,
    height: 720,
  }));

  it('places four frames in a 2x2 grid with header bars and fixed gaps', () => {
    const layout = calculateContactSheetLayout(frames.slice(0, 4), 2, {
      cellWidth: 320,
      cellHeight: 180,
      titleHeight: 40,
      gap: 12,
      padding: 20,
    });

    expect(layout.width).toBe(692);
    expect(layout.height).toBe(492);
    expect(layout.cells.map(({ x, y, imageY }) => ({ x, y, imageY }))).toEqual([
      { x: 20, y: 20, imageY: 60 },
      { x: 352, y: 20, imageY: 60 },
      { x: 20, y: 252, imageY: 292 },
      { x: 352, y: 252, imageY: 292 },
    ]);
  });

  it('places six frames in three columns and two rows', () => {
    const layout = calculateContactSheetLayout(frames, 3, {
      cellWidth: 300,
      cellHeight: 168,
      titleHeight: 36,
      gap: 10,
      padding: 16,
    });

    expect(layout.width).toBe(952);
    expect(layout.height).toBe(450);
    expect(layout.cells[2]).toMatchObject({ x: 636, y: 16 });
    expect(layout.cells[3]).toMatchObject({ x: 16, y: 230 });
  });

  it('rejects excess cells for the selected grid while allowing a partial final sheet', () => {
    expect(() => calculateContactSheetLayout(frames, 2)).toThrow();
    expect(calculateContactSheetLayout(frames.slice(0, 1), 2).cells).toHaveLength(1);
  });
});
