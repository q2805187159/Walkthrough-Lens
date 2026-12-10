import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createStorage,
  listMediaChunks,
  listScreenshotsBySession,
  listTranscriptsBySession,
  openWalkthroughDB,
  putSession,
  type ScreenshotRecord,
  type Storage,
} from '../src/storage/db';
import {
  processSession,
  type SessionProcessingDeps,
} from '../src/media/sessionProcessor';
import type { WalkthroughSession } from '../src/types/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000001';
const otherSessionId = '0190a5e6-0000-7000-8000-000000000002';
const now = 1700000000000;

function makeSession(id = sessionId): WalkthroughSession {
  return {
    id,
    title: 'Session',
    mode: 'tab',
    outputTemplateId: 'builtin:walkthrough-review',
    userGoalPrompt: '',
    pageContext: {
      url: 'https://example.com',
      title: '',
      viewport: { width: 1280, height: 720 },
      userAgent: '',
      frameworkDetected: 'unknown',
    },
    startedAt: now,
    endedAt: now + 120000,
    durationMs: 120000,
    status: 'ready',
  };
}

function screenshot(id: string, owner = sessionId): ScreenshotRecord {
  return {
    id,
    sessionId: owner,
    timestampMs: 1000,
    original: new Blob(['png'], { type: 'image/png' }),
    compressed: new Blob(['webp'], { type: 'image/webp' }),
    width: 20,
    height: 10,
    mimeType: 'image/png',
    generatedKeyframe: true,
  };
}

let storage: Storage;

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  storage = createStorage(await openWalkthroughDB());
  await putSession(storage, makeSession());
  await putSession(storage, makeSession(otherSessionId));
  await storage.db.put('mediaChunks', {
    sessionId,
    track: 'mic',
    seq: 0,
    blob: new Blob(['audio']),
    timestampMs: 0,
  });
  await storage.db.put('screenshots', {
    ...screenshot('0190a5e6-0000-7000-8000-000000000010'),
    generatedKeyframe: false,
  });
  await storage.db.put('screenshots', screenshot('0190a5e6-0000-7000-8000-000000000011'));
  await storage.db.put(
    'screenshots',
    screenshot('0190a5e6-0000-7000-8000-000000000012', otherSessionId),
  );
});

describe('processSession', () => {
  it('transcribes the microphone track, extracts frames, and atomically replaces only generated artifacts', async () => {
    const deps: SessionProcessingDeps = {
      transcribe: vi.fn(async ({ audio }) => {
        expect(await audio.text()).toBe('audio');
        return [
          {
            id: '0190a5e6-0000-7000-8000-000000000020',
            sessionId,
            startMs: 0,
            endMs: 900,
            text: '按钮没有反应',
            provider: 'mock',
          },
        ];
      }),
      extractKeyframes: vi.fn(async () => [
        screenshot('0190a5e6-0000-7000-8000-000000000021'),
      ]),
    };

    const result = await processSession(storage, sessionId, deps);

    expect(result.transcripts).toHaveLength(1);
    expect(result.keyframes).toHaveLength(1);
    expect(
      (await listTranscriptsBySession(storage, sessionId)).map((s) => s.text),
    ).toEqual(['按钮没有反应']);
    expect((await listScreenshotsBySession(storage, sessionId)).map((s) => s.id)).toEqual(
      ['0190a5e6-0000-7000-8000-000000000010', '0190a5e6-0000-7000-8000-000000000021'],
    );
    expect(
      (await listScreenshotsBySession(storage, otherSessionId)).map((s) => s.id),
    ).toEqual(['0190a5e6-0000-7000-8000-000000000012']);
    expect(await listMediaChunks(storage, sessionId, 'mic')).toHaveLength(1);
  });

  it('continues extracting keyframes and returns asrWarning when transcription fails', async () => {
    const frameId = '0190a5e6-0000-7000-8000-000000000029';
    const deps: SessionProcessingDeps = {
      transcribe: vi.fn(async () => {
        throw new Error('provider unavailable');
      }),
      extractKeyframes: vi.fn(async () => [screenshot(frameId)]),
    };

    const result = await processSession(storage, sessionId, deps);

    expect(result.asrError).toBe('provider unavailable');
    expect(result.asrWarning).toBe('provider unavailable');
    expect(result.transcripts).toEqual([]);
    expect(result.keyframes).toHaveLength(1);
    expect(deps.extractKeyframes).toHaveBeenCalledTimes(1);
    expect(await listMediaChunks(storage, sessionId, 'mic')).toHaveLength(1);
    expect(await listTranscriptsBySession(storage, sessionId)).toEqual([]);
    expect(
      (await listScreenshotsBySession(storage, sessionId)).map((item) => item.id),
    ).toContain(frameId);
  });

  it('preserves existing artifacts when an extractor returns after analysis is stopped', async () => {
    const controller = new AbortController();
    const result = processSession(storage, sessionId, {
      transcribe: async () => [],
      extractKeyframes: async () => {
        controller.abort();
        return [screenshot('0190a5e6-0000-7000-8000-000000000021')];
      },
    }, controller.signal);
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect((await listScreenshotsBySession(storage, sessionId)).map((frame) => frame.id)).toEqual([
      '0190a5e6-0000-7000-8000-000000000010',
      '0190a5e6-0000-7000-8000-000000000011',
    ]);
  });

  it('rolls back a retry if a generated ID collides with a frame from another session', async () => {
    const deps: SessionProcessingDeps = {
      transcribe: async () => [],
      extractKeyframes: async () => [screenshot('0190a5e6-0000-7000-8000-000000000012')],
    };
    await expect(processSession(storage, sessionId, deps)).rejects.toThrow();
    expect(
      (await listScreenshotsBySession(storage, sessionId)).map((frame) => frame.id),
    ).toEqual([
      '0190a5e6-0000-7000-8000-000000000010',
      '0190a5e6-0000-7000-8000-000000000011',
    ]);
    expect(await listScreenshotsBySession(storage, otherSessionId)).toHaveLength(1);
  });

  it('refuses to process another or unfinished session and does not overwrite its artifacts', async () => {
    const deps: SessionProcessingDeps = {
      transcribe: vi.fn(async () => []),
      extractKeyframes: vi.fn(async () => []),
    };
    await expect(processSession(storage, otherSessionId, deps)).rejects.toThrow(/audio/i);
    await putSession(storage, { ...makeSession(), status: 'recording' });
    await expect(processSession(storage, sessionId, deps)).rejects.toThrow(/ready/i);
    expect(deps.transcribe).not.toHaveBeenCalled();
  });

  it('rejects a concurrent retry for the same session while processing is active', async () => {
    let releaseTranscription!: () => void;
    const transcriptionGate = new Promise<void>((resolve) => {
      releaseTranscription = resolve;
    });
    const deps: SessionProcessingDeps = {
      transcribe: vi.fn(async () => {
        await transcriptionGate;
        return [];
      }),
      extractKeyframes: vi.fn(async () => []),
    };
    const active = processSession(storage, sessionId, deps);
    await vi.waitFor(() => expect(deps.transcribe).toHaveBeenCalledTimes(1));
    const retry = processSession(storage, sessionId, deps);
    const retryResult = await Promise.race([
      retry.then(
        () => ({ status: 'resolved' as const }),
        (error: Error) => ({ status: 'rejected' as const, error }),
      ),
      new Promise<{ status: 'pending' }>((resolve) =>
        setTimeout(() => resolve({ status: 'pending' }), 50),
      ),
    ]);
    releaseTranscription();
    await active;
    expect(retryResult.status).toBe('rejected');
    if (retryResult.status === 'rejected')
      expect(retryResult.error.message).toMatch(/already processing/i);
  });
});
