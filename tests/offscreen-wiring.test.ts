import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOffscreenWiring, type OffscreenBinding } from '../src/media/offscreenWiring';
import { createStorage, listMediaChunks, openWalkthroughDB, addMediaChunk, deleteMediaChunksBySession } from '../src/storage/db';
import { makeEnvelope } from '../src/shared/protocol';
import type { RecorderLike } from '../src/media/recordingEngine';
import type { ScreenshotRecord } from '../src/storage/db';

/**
 * Offscreen 装配层端到端：真实 createOffscreenWiring + 真实 RecordingEngine +
 * 真实 ChunkWriter + 真实 IndexedDB（fake-indexeddb）。只替换浏览器媒体原语
 * （MediaStream / MediaRecorder / AudioGraph）。评审 C-2（分片 sessionId 写成
 * 'pending'）就出在这层——这里直接断言 IndexedDB 里的分片键。
 */

const SID = '0190a5e6-0000-7000-8000-000000000001';

/* ------------------------------ 媒体假件 ------------------------------ */

function fakeStream(): MediaStream {
  const track = { enabled: true, stop: () => undefined, readyState: 'live', kind: 'audio' };
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
    get id() {
      return 'fake';
    },
  } as unknown as MediaStream;
}

class FakeRecorder implements RecorderLike {
  stream: MediaStream;
  ondataavailable: ((chunk: Blob) => void) | null = null;
  calls: string[] = [];
  timeslice = 0;
  constructor(stream: MediaStream) {
    this.stream = stream;
  }
  start(timeslice: number): void {
    this.timeslice = timeslice;
    this.calls.push('start');
  }
  pause(): void {
    this.calls.push('pause');
  }
  resume(): void {
    this.calls.push('resume');
  }
  stop(): void {
    this.calls.push('stop');
    this.ondataavailable?.(new Blob(['final']));
  }
  /** 模拟 MediaRecorder 的 timeslice 触发。 */
  tick(data = 'chunk'): void {
    this.ondataavailable?.(new Blob([data]));
  }
}

function makeBinding() {
  const events: Array<{ type: string; payload: unknown }> = [];
  const recorders: FakeRecorder[] = [];
  const closed: string[] = [];
  const streams = { tab: fakeStream(), mic: fakeStream(), display: fakeStream(), mixed: fakeStream(), micOnly: fakeStream() };
  let now = 0;

  const binding: OffscreenBinding = {
    redeemTabStream: async () => ({ tabStream: streams.tab }),
    getMicStream: async () => ({ stream: streams.mic, fellBack: false }),
    getDisplayStream: async () => streams.display,
    buildGraph: () => ({
      mixedStream: streams.mixed,
      micOnlyStream: streams.micOnly,
      analyserSampler: () => -12,
      close: () => {
        closed.push('graph');
      },
    }),
    createRecorder: (stream) => {
      const r = new FakeRecorder(stream);
      recorders.push(r);
      return r;
    },
    now: () => now,
    makeTimer: () => ({ set: () => 1, clear: () => undefined }),
    emit: (type, payload) => {
      events.push({ type, payload });
    },
    chunkSink: {
      writeChunk: async (c) => {
        addMediaChunkCalled.push(c);
      },
      deleteAll: async (sessionId) => {
        deletedSessions.push(sessionId);
      },
    },
  };
  const addMediaChunkCalled: Parameters<typeof addMediaChunk>[1][] = [];
  const deletedSessions: string[] = [];
  return {
    binding,
    events,
    recorders,
    closed,
    streams,
    addMediaChunkCalled,
    deletedSessions,
    advance(ms: number) {
      now += ms;
    },
  };
}

/* ------------------------------ 测试 ------------------------------ */

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});

describe('Offscreen 装配（命令 → 引擎 → 事件）', () => {
  it('start-tab-capture → 双 recorder 启动 + recording-started 事件', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    const resp = await w.onMessage(
      makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID, streamId: 's-1' }),
    );
    expect(resp).toBe(true);
    expect(h.recorders.length).toBe(2);
    expect(h.recorders[0]!.timeslice).toBe(5000);
    expect(h.events.map((e) => e.type)).toContain('recording-started');
    expect(w.status()).toMatchObject({ sessionId: SID, state: 'recording' });
  });

  it('start-display-capture 同样双 recorder', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    await w.onMessage(makeEnvelope('wl/media', 'start-display-capture', { sessionId: SID }));
    expect(h.recorders.length).toBe(2);
    expect(w.status().state).toBe('recording');
  });

  it('pause / resume 透传到双 recorder', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    await w.onMessage(makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID, streamId: 's' }));
    await w.onMessage(makeEnvelope('wl/media', 'pause', { sessionId: SID }));
    await w.onMessage(makeEnvelope('wl/media', 'resume', { sessionId: SID }));
    for (const r of h.recorders) expect(r.calls).toEqual(['start', 'pause', 'resume']);
  });

  it('set-mic-muted 校验 sessionId 后切换 mic track，不影响网页轨', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    const micTrack = h.streams.mic.getAudioTracks()[0] as MediaStreamTrack & { enabled: boolean };
    const tabTrack = h.streams.tab.getAudioTracks()[0] as MediaStreamTrack & { enabled: boolean };
    await w.onMessage(makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID, streamId: 's' }));

    await w.onMessage(makeEnvelope('wl/media', 'set-mic-muted', { sessionId: SID, muted: true }));
    expect(micTrack.enabled).toBe(false);
    expect(tabTrack.enabled).toBe(true);
    expect(h.events.at(-1)).toEqual({ type: 'mic-muted', payload: { sessionId: SID, muted: true } });

    await w.onMessage(makeEnvelope('wl/media', 'set-mic-muted', {
      sessionId: '0190a5e6-0000-7000-8000-000000000002', muted: true,
    }));
    expect(h.events.filter((event) => event.type === 'mic-muted')).toHaveLength(1);
  });

  it('stop-session(finish) → recording-finished 事件；暂停段不计入 durationMs', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    await w.onMessage(makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID, streamId: 's' }));
    h.advance(10_000);
    await w.onMessage(makeEnvelope('wl/media', 'pause', { sessionId: SID }));
    h.advance(30_000);
    await w.onMessage(makeEnvelope('wl/media', 'resume', { sessionId: SID }));
    h.advance(10_000);
    await w.onMessage(makeEnvelope('wl/media', 'stop-session', { sessionId: SID, reason: 'finish' }));
    const finished = h.events.find((e) => e.type === 'recording-finished');
    expect((finished?.payload as { durationMs: number }).durationMs).toBe(20_000);
    expect(w.status().state).toBe('ready');
  });

  it('stop-session(cancel) → purge 该会话 + recording-cancelled + 全 track stop + graph close', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    await w.onMessage(makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID, streamId: 's' }));
    await w.onMessage(makeEnvelope('wl/media', 'stop-session', { sessionId: SID, reason: 'cancel' }));
    expect(h.deletedSessions).toEqual([SID]); // purge 的是真实会话 id（不是 'pending'）
    expect(h.events.map((e) => e.type)).toContain('recording-cancelled');
    expect(h.closed).toContain('graph');
    expect(w.status().state).toBe('cancelled');
  });

  it('分片写入携带真实 sessionId 与 track（评审 C-2 回归：不是 "pending"）', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    await w.onMessage(makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID, streamId: 's' }));
    h.recorders[0]!.tick('a'); // av 轨
    h.recorders[1]!.tick('m'); // mic 轨
    h.recorders[0]!.tick('b');
    await w.onMessage(makeEnvelope('wl/media', 'stop-session', { sessionId: SID, reason: 'finish' }));
    expect(h.addMediaChunkCalled.map((c) => `${c.sessionId}:${c.track}:${c.seq}`)).toEqual([
      `${SID}:av:0`,
      `${SID}:mic:0`,
      `${SID}:av:1`,
      `${SID}:av:2`, // stop 的收尾帧
      `${SID}:mic:1`,
    ]);
  });

  it('payload 非法的命令被丢弃（记 warn）且不触发引擎', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const resp = await w.onMessage(
        makeEnvelope('wl/media', 'start-tab-capture', { sessionId: 'not-a-uuid', streamId: '' }),
      );
      expect(resp).toBe(true); // 吞掉但不 reject 发送方（评审 I-5）
      expect(h.recorders.length).toBe(0);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('非 wl/media 通道与非信封消息返回 undefined（不处理；不得 false——会抢占 SW 主 listener 的响应）', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    // 真机 bug：offscreen 对 panel 发来的 get-status 返回 false，按 Chrome 多 listener
    // 语义抢占了 SW router.handle 的响应 → popup 录制中状态闪烁。
    expect(await w.onMessage({ v: 1, channel: 'wl/panel', type: 'x', payload: {}, requestId: 'r', ts: 0 })).toBeUndefined();
    expect(await w.onMessage('garbage')).toBeUndefined();
    expect(await w.onMessage(null)).toBeUndefined();
  });

  it('get-engine-status 返回当前引擎状态（SW 冷启动恢复依赖）', async () => {
    const h = makeBinding();
    const w = createOffscreenWiring(h.binding);
    expect(await w.onMessage(makeEnvelope('wl/media', 'get-engine-status', {}))).toMatchObject({
      sessionId: null,
      state: 'idle',
    });
    await w.onMessage(makeEnvelope('wl/media', 'start-display-capture', { sessionId: SID }));
    expect(await w.onMessage(makeEnvelope('wl/media', 'get-engine-status', {}))).toMatchObject({
      sessionId: SID,
      state: 'recording',
    });
  });

  it('captures a frame from the current recording stream and stores it with the annotation time', async () => {
    const h = makeBinding();
    const frames: ScreenshotRecord[] = [];
    const original = new Blob(['frame'], { type: 'image/png' });
    const grabFrame = vi.fn(async () => ({ original, width: 800, height: 600 }));
    const wiring = createOffscreenWiring({
      ...h.binding,
      grabFrame,
      saveScreenshot: async (frame) => { frames.push(frame); return true; },
    });
    await wiring.onMessage(makeEnvelope('wl/media', 'start-display-capture', { sessionId: SID }));
    const response = await wiring.onMessage(makeEnvelope('wl/media', 'capture-annotation', {
      sessionId: SID, timestampMs: 1500,
    }));
    expect(grabFrame).toHaveBeenCalledWith(h.streams.mixed);
    expect(frames[0]).toMatchObject({ sessionId: SID, timestampMs: 1500, original, mimeType: 'image/png' });
    expect(response).toEqual({ screenshotId: frames[0]?.id, width: 800, height: 600 });
    const stale = await wiring.onMessage(makeEnvelope('wl/media', 'capture-annotation', {
      sessionId: '0190a5e6-0000-7000-8000-000000000002',
    }));
    expect(stale).toBeUndefined();
    expect(grabFrame).toHaveBeenCalledTimes(1);
  });
});

describe('Offscreen 装配 + 真实 IndexedDB：分片真的落到会话键上', () => {
  it('processes only validated ready-session requests relayed by Background', async () => {
    const h = makeBinding();
    const processArtifacts = vi.fn(async () => undefined);
    const wiring = createOffscreenWiring({ ...h.binding, processArtifacts });
    const request = makeEnvelope('wl/media', 'process-artifacts', { sessionId: SID, transcripts: [] });
    expect(wiring.onMessage(request)).toBeUndefined();
    expect(wiring.onMessage(makeEnvelope('wl/media', 'process-artifacts', {
      sessionId: SID, transcripts: [{ sessionId: crypto.randomUUID() }],
    }), true)).toBeUndefined();
    expect(processArtifacts).not.toHaveBeenCalled();
    expect(await wiring.onMessage(request, true)).toEqual({ ok: true });
    expect(processArtifacts).toHaveBeenCalledWith({ sessionId: SID, transcripts: [] });
  });

  it('keeps the recording engine available when a post-processing operation fails', async () => {
    const h = makeBinding();
    const wiring = createOffscreenWiring({
      ...h.binding,
      processArtifacts: async () => { throw new Error('decode failed'); },
    });
    const request = makeEnvelope('wl/media', 'process-artifacts', { sessionId: SID });
    expect(await wiring.onMessage(request, true)).toEqual({ ok: false, error: 'decode failed' });
    expect(wiring.status().state).toBe('idle');
  });

  it('cancels only the matching trusted artifact processing request', async () => {
    const h = makeBinding();
    const requestId = crypto.randomUUID();
    let signal: AbortSignal | undefined;
    let finishJob = () => undefined as void;
    const wiring = createOffscreenWiring({
      ...h.binding,
      processArtifacts: (_request, operationSignal) => new Promise((resolve) => {
        signal = operationSignal;
        finishJob = resolve;
      }),
    });
    const processing = wiring.onMessage(makeEnvelope('wl/media', 'process-artifacts', { sessionId: SID, requestId }), true);
    const cancel = (sessionId: string) => makeEnvelope('wl/media', 'cancel-artifact-processing', { sessionId, requestId });
    expect(wiring.onMessage(cancel(SID), false)).toBeUndefined();
    await wiring.onMessage(cancel(crypto.randomUUID()), true);
    expect(signal?.aborted ?? false).toBe(false);
    const acknowledged = await wiring.onMessage(cancel(SID), true);
    finishJob();
    expect(acknowledged).toBe(true);
    expect(signal?.aborted).toBe(true);
    await expect(processing).resolves.toMatchObject({ ok: false });
  });

  it('分片写入 IndexedDB 后可按 sessionId+track 列出；cancel 后清空', async () => {
    const h = makeBinding();
    const storage = createStorage(await openWalkthroughDB());
    const realBinding: OffscreenBinding = {
      ...h.binding,
      chunkSink: {
        writeChunk: (c) => addMediaChunk(storage, c),
        deleteAll: (sessionId) => deleteMediaChunksBySession(storage, sessionId),
      },
    };
    const w = createOffscreenWiring(realBinding);
    await w.onMessage(makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID, streamId: 's' }));
    h.recorders[0]!.tick('a');
    h.recorders[1]!.tick('m');
    await w.onMessage(makeEnvelope('wl/media', 'stop-session', { sessionId: SID, reason: 'finish' }));

    // 真实 IndexedDB 查询：这就是 Side Panel 回放读的数据路径。
    const av = await listMediaChunks(storage, SID, 'av');
    const mic = await listMediaChunks(storage, SID, 'mic');
    expect(av.length).toBeGreaterThanOrEqual(1);
    expect(mic.length).toBeGreaterThanOrEqual(1);
    expect(await av[0]!.blob.text()).toBe('a');

    // 新会话 cancel → 只清自己的分片
    const SID2 = '0190a5e6-0000-7000-8000-000000000002';
    await w.onMessage(makeEnvelope('wl/media', 'start-tab-capture', { sessionId: SID2, streamId: 's2' }));
    await w.onMessage(makeEnvelope('wl/media', 'stop-session', { sessionId: SID2, reason: 'cancel' }));
    expect(await listMediaChunks(storage, SID2)).toEqual([]);
    expect((await listMediaChunks(storage, SID)).length).toBeGreaterThanOrEqual(1); // 原会话保留
  });
});
