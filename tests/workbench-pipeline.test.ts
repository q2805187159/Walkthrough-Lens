import { describe, expect, it, vi } from 'vitest';
import { createWorkbenchPipeline } from '../src/background/workbenchPipeline';
import { alignWorkbenchEvents } from '../src/background/workbenchEvidence';
import type { CapturedEvent } from '../src/types/schema';

describe('workbench pipeline request scope', () => {
  it('rejects a duplicate session request and permits another after completion', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const pipeline = createWorkbenchPipeline({
      async prepare() { await pending; return { ok: true }; },
      associate: vi.fn(),
      organize: vi.fn().mockResolvedValue({ ok: true }),
    });
    const active = pipeline({ sessionId: 'same' });
    await expect(pipeline({ sessionId: 'same' })).resolves.toMatchObject({ ok: false });
    release();
    await expect(active).resolves.toEqual({ ok: true });
    await expect(pipeline({ sessionId: 'same' })).resolves.toEqual({ ok: true });
  });

  it('does not start media processing after cancellation before dispatch', async () => {
    const controller = new AbortController();
    const prepare = vi.fn();
    const later = vi.fn();
    controller.abort();
    await expect(createWorkbenchPipeline({ prepare, associate: later, organize: later })(
      { sessionId: 's' }, { signal: controller.signal },
    )).rejects.toMatchObject({ name: 'AbortError' });
    expect(prepare).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
  });
});

describe('background workbench pipeline', () => {
  it('normalizes event wall offsets to media time and keeps source and screenshot references', () => {
    const event = { timestampMs: 6200, screenshotId: 'frame', sourceHint: { filePath: 'src/checkout.tsx', line: 8 } } as CapturedEvent;
    const recording = { startedAt: 1000, durationMs: 6000, pauses: [{ startMs: 3000, endMs: 5200 }] };
    expect(alignWorkbenchEvents([event], [], recording)).toEqual([{ ...event, timestampMs: 4000 }]);
    expect(event.timestampMs).toBe(6200);
  });

  it('does not report completion or call the model when analysis fails', async () => {
    const organize = vi.fn();
    const pipeline = createWorkbenchPipeline({
      prepare: vi.fn().mockResolvedValue({ ok: false, error: '语音转写失败' }),
      associate: vi.fn(),
      organize,
    });
    const events: string[] = [];
    await expect(pipeline({ sessionId: 's' }, { emit: (event) => events.push(event.type) }))
      .resolves.toEqual({ ok: false, error: '语音转写失败' });
    expect(events).not.toContain('done');
    expect(organize).not.toHaveBeenCalled();
  });

  it('drops analysis resolving after stop and never begins evidence or AI', async () => {
    const controller = new AbortController();
    const associate = vi.fn();
    const organize = vi.fn();
    const pipeline = createWorkbenchPipeline({
      prepare: vi.fn().mockImplementation(async () => {
        controller.abort();
        return { ok: true };
      }),
      associate,
      organize,
    });
    await expect(pipeline({ sessionId: 's' }, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(associate).not.toHaveBeenCalled();
    expect(organize).not.toHaveBeenCalled();
  });

  it('reports real transcribe, frame, evidence and organization phases in order', async () => {
    const pipeline = createWorkbenchPipeline({
      prepare: vi.fn().mockImplementation(async (_request, report) => {
        report('transcribe', '转写');
        report('keyframes', '关键帧');
        return { ok: true };
      }),
      associate: vi.fn().mockResolvedValue(undefined),
      organize: vi.fn().mockResolvedValue({ ok: true, view: 'document' }),
    });
    const phases: string[] = [];
    await expect(pipeline({ sessionId: 's' }, {
      emit: (event) => { if (event.type === 'status' && event.stage) phases.push(event.stage); },
    })).resolves.toEqual({ ok: true, view: 'document' });
    expect(phases).toEqual(['transcribe', 'keyframes', 'evidence', 'organize']);
  });
});
