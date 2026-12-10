import { describe, expect, it, vi } from 'vitest';
import { buildBrowserAudioGraph } from '../src/media/audioPipeline';
import { createChunkWriter, type ChunkSink } from '../src/media/chunkWriter';
import { createRecordingEngine, type EngineDeps, type RecorderLike } from '../src/media/recordingEngine';

const sid = '0190a5e6-0000-7000-8000-000000000001';

/* ------------------------------ 假件 ------------------------------ */

/** Node 环境无 MediaStream——最小假件（引擎只用 getTracks/stop）。 */
function fakeStream(): MediaStream & { stopped: boolean; track: { enabled: boolean } } {
  let stopped = false;
  const track = {
    enabled: true,
    stop: () => { stopped = true; },
    get readyState() { return stopped ? 'ended' : 'live'; },
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
    get stopped() { return stopped; },
    track,
  } as unknown as MediaStream & { stopped: boolean; track: { enabled: boolean } };
  return stream;
}

class FakeTimer {
  private fns: Array<{ fn: () => void; at: number; id: number }> = [];
  private nextId = 1;
  private now = 0;
  set(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.fns.push({ fn, at: this.now + ms, id });
    return id;
  }
  clear(id: number): void {
    this.fns = this.fns.filter((f) => f.id !== id);
  }
  /** 推进时间并触发到期回调。 */
  tick(ms: number): void {
    this.now += ms;
    for (const f of [...this.fns].sort((a, b) => a.at - b.at)) {
      if (f.at <= this.now) {
        this.fns = this.fns.filter((x) => x.id !== f.id);
        f.fn();
      }
    }
  }
}

class FakeRecorder implements RecorderLike {
  stream: MediaStream;
  timeslice = 0;
  calls: string[] = [];
  chunks: Blob[] = [];
  ondataavailable: ((chunk: Blob) => void) | null = null;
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
    // 模拟收尾帧：触发引擎挂接的 ondataavailable。
    this.chunks.push(new Blob(['final']));
    this.ondataavailable?.(new Blob(['final']));
  }
  /** 模拟 MediaRecorder timeslice 触发的 ondataavailable。 */
  emitChunk(data = 'chunk'): void {
    this.chunks.push(new Blob([data]));
    this.ondataavailable?.(new Blob([data]));
  }
}

interface Harness {
  deps: EngineDeps;
  events: Array<{ type: string; payload: unknown }>;
  recoders: FakeRecorder[];
  timers: FakeTimer;
  graphClosed: () => boolean;
  purged: () => boolean;
  written: string[];
  micStream: ReturnType<typeof fakeStream>;
  tabStream: ReturnType<typeof fakeStream>;
}

function makeHarness(opts: { failStart?: 'mic' | 'display' | 'tab' } = {}): Harness {
  const events: Array<{ type: string; payload: unknown }> = [];
  const written: string[] = [];
  const recoders: FakeRecorder[] = [];
  const timers = new FakeTimer();
  let graphClosed = false;
  let purged = false;

  const micStream = fakeStream();
  const tabStream = fakeStream();
  const displayStream = fakeStream();
  const mixed = fakeStream();
  const micOnly = fakeStream();

  const deps: EngineDeps = {
    redeemTabStream: async (id) => {
      if (opts.failStart === 'tab') throw new Error('streamId expired');
      void id;
      return { tabStream };
    },
    getMicStream: async () => {
      if (opts.failStart === 'mic') throw new Error('NotAllowedError');
      return { stream: micStream, fellBack: false };
    },
    getDisplayStream: async () => {
      if (opts.failStart === 'display') throw new Error('NotAllowedError');
      return displayStream;
    },
    buildGraph: () => ({
      mixedStream: mixed,
      micOnlyStream: micOnly,
      analyserSampler: () => -12, // dBFS
      close: () => { graphClosed = true; },
    }),
    createRecorder: (stream) => {
      const r = new FakeRecorder(stream);
      recoders.push(r);
      return r;
    },
    chunkWriter: {
      push: (track, blob) => { written.push(`${track}:${(blob as Blob & { __id?: string }).__id ?? 'b'}`); void blob; },
      flush: async () => {},
      purge: async () => { purged = true; },
    },
    emit: (type, payload) => { events.push({ type, payload }); },
    now: () => timers['now'] as unknown as number,
    makeTimer: () => timers,
  };
  return { deps, events, recoders, timers, graphClosed: () => graphClosed, purged: () => purged, written, micStream, tabStream };
}

/* ------------------------------ 测试 ------------------------------ */

describe('RecordingEngine（注入假件）', () => {
  it('startTab：双 recorder（av+mic）、timeslice=5000、emit recording-started', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    expect(h.recoders.length).toBe(2);
    expect(h.recoders[0]?.timeslice).toBe(5000);
    expect(h.recoders[1]?.timeslice).toBe(5000);
    expect(h.events.map((e) => e.type)).toContain('recording-started');
    expect(engine.status().sessionId).toBe(sid);
    expect(engine.status().state).toBe('recording');
  });

  it('startDisplay：同样双 recorder', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startDisplay({ sessionId: sid });
    expect(h.recoders.length).toBe(2);
    expect(h.events.map((e) => e.type)).toContain('recording-started');
  });

  it('reports a blocked display context separately from user denial', async () => {
    const h = makeHarness();
    h.deps.getDisplayStream = async () => {
      throw new DOMException('Document is not focused', 'InvalidStateError');
    };
    const blocked = createRecordingEngine(h.deps);
    await blocked.startDisplay({ sessionId: sid });
    expect(h.events.at(-1)).toMatchObject({
      type: 'engine-error',
      payload: { sessionId: sid, code: 'display-context-unavailable' },
    });

    h.deps.getDisplayStream = async () => {
      throw new DOMException('User cancelled', 'NotAllowedError');
    };
    const denied = createRecordingEngine(h.deps);
    await denied.startDisplay({ sessionId: sid });
    expect(h.events.at(-1)).toMatchObject({
      type: 'engine-error',
      payload: { sessionId: sid, code: 'display-selection-cancelled' },
    });
  });

  it('cancels a pending picker and releases a display stream that arrives later', async () => {
    const h = makeHarness();
    const display = fakeStream();
    let selectWindow: (stream: MediaStream) => void = () => undefined;
    h.deps.getDisplayStream = () => new Promise((resolve) => { selectWindow = resolve; });
    const engine = createRecordingEngine(h.deps);
    const start = engine.startDisplay({ sessionId: sid });
    expect(engine.status()).toMatchObject({ state: 'preparing', sessionId: sid });
    await engine.cancel();
    selectWindow(display);
    await start;
    expect(display.stopped).toBe(true);
    expect(engine.status().state).toBe('cancelled');
    expect(h.recoders).toHaveLength(0);
  });

  it('releases desktop tracks when subsequent microphone acquisition fails', async () => {
    const h = makeHarness({ failStart: 'mic' });
    const display = fakeStream();
    h.deps.getDisplayStream = async () => display;
    await createRecordingEngine(h.deps).startDisplay({ sessionId: sid });
    expect(display.stopped).toBe(true);
  });

  it('releases acquired display tracks immediately while a cancelled microphone request is unresolved', async () => {
    const h = makeHarness();
    const display = fakeStream();
    let grantMicrophone = () => undefined as void;
    let requestingMic = false;
    h.deps.getDisplayStream = async () => display;
    h.deps.getMicStream = () => new Promise((resolve) => {
      requestingMic = true;
      grantMicrophone = () => resolve({ stream: h.micStream, fellBack: false });
    });
    const engine = createRecordingEngine(h.deps);
    const start = engine.startDisplay({ sessionId: sid });
    await expect.poll(() => requestingMic).toBe(true);
    await engine.cancel();
    expect(display.stopped).toBe(true);
    grantMicrophone();
    await start;
    expect(h.micStream.stopped).toBe(true);
  });

  it('flushes the capture when the system stops sharing the display', async () => {
    const h = makeHarness();
    const primaryTrack = new EventTarget();
    Object.assign(primaryTrack, { stop: () => undefined, readyState: 'live' });
    h.deps.getDisplayStream = async () => ({
      getTracks: () => [primaryTrack],
      getVideoTracks: () => [primaryTrack],
    }) as unknown as MediaStream;
    const engine = createRecordingEngine(h.deps);
    await engine.startDisplay({ sessionId: sid });
    primaryTrack.dispatchEvent(new Event('ended'));
    await expect.poll(() => engine.status().state).toBe('ready');
    expect(h.events.filter((event) => event.type === 'recording-finished')).toHaveLength(1);
    expect(h.written).toEqual(['av:b', 'mic:b']);
  });

  it('启动失败 → emit engine-error（如麦克风被拒）', async () => {
    const h = makeHarness({ failStart: 'mic' });
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    const err = h.events.find((e) => e.type === 'engine-error');
    expect(err).toBeDefined();
    expect((err?.payload as { code: string }).code).toMatch(/mic|NotAllowed/i);
    expect(engine.status().state).toBe('failed');
  });

  it('pause/resume 双 recorder 同步调用', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    engine.pause();
    engine.resume();
    for (const r of h.recoders) {
      expect(r.calls).toEqual(['start', 'pause', 'resume']);
    }
  });

  it('setMicMuted 仅切换麦克风输入轨并发出状态事件', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });

    engine.setMicMuted({ sessionId: sid, muted: true });
    expect(h.micStream.track.enabled).toBe(false);
    expect(h.tabStream.track.enabled).toBe(true);
    expect(h.events.at(-1)).toEqual({ type: 'mic-muted', payload: { sessionId: sid, muted: true } });

    engine.setMicMuted({ sessionId: sid, muted: false });
    expect(h.micStream.track.enabled).toBe(true);
    expect(h.events.at(-1)).toEqual({ type: 'mic-muted', payload: { sessionId: sid, muted: false } });
  });

  it('ignores mute commands for a different session', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });

    engine.setMicMuted({ sessionId: '0190a5e6-0000-7000-8000-000000000002', muted: true });
    expect(h.micStream.track.enabled).toBe(true);
    expect(h.events.map((event) => event.type)).not.toContain('mic-muted');
  });

  it('pause/resume 发出 recording-paused / recording-resumed 事件（真机 bug：暂停后 popup 无变化）', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    engine.pause();
    expect(engine.status().state).toBe('paused');
    engine.resume();
    expect(engine.status().state).toBe('recording');
    const types = h.events.map((e) => e.type);
    expect(types).toContain('recording-paused');
    expect(types).toContain('recording-resumed');
    // 顺序：started → paused → resumed
    expect(types.indexOf('recording-paused')).toBeLessThan(types.indexOf('recording-resumed'));
    expect(h.events.find((e) => e.type === 'recording-paused')?.payload).toEqual({ sessionId: sid });
  });

  it('非 recording 态 pause / 非 paused 态 resume：不动作、不发事件（幂等）', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    engine.resume(); // recording 态 resume：无效
    engine.pause();
    engine.pause(); // paused 态再 pause：无效
    const pausedCount = h.events.filter((e) => e.type === 'recording-paused').length;
    expect(pausedCount).toBe(1);
  });

  it('finish：暂停段不计入 durationMs（假时钟拨 10s→pause→30s→resume→10s→finish=20s）', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    h.timers.tick(10_000);
    engine.pause();
    h.timers.tick(30_000); // 暂停段
    engine.resume();
    h.timers.tick(10_000);
    const result = await engine.finish();
    expect(result.durationMs).toBe(20_000);
    const finished = h.events.find((e) => e.type === 'recording-finished');
    expect((finished?.payload as { durationMs: number }).durationMs).toBe(20_000);
    expect(finished?.payload).toMatchObject({ pauses: [{ startMs: 10_000, endMs: 40_000 }] });
    expect(engine.status().state).toBe('ready');
  });

  it('cancel：全 track stop + graph close + 分片 purge + emit recording-cancelled', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    h.timers.tick(3000);
    await engine.cancel();
    expect(h.events.map((e) => e.type)).toContain('recording-cancelled');
    expect(h.graphClosed()).toBe(true);
    expect(h.purged()).toBe(true);
    for (const r of h.recoders) expect(r.calls).toContain('stop');
  });

  it('audio-level 节流：250ms 一次（I-3 batch 窗口；625ms 内 2 次）', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-1' });
    engine.startLevelLoop();
    h.timers.tick(25); h.timers.tick(25); h.timers.tick(25); h.timers.tick(25);
    h.timers.tick(25); h.timers.tick(25); h.timers.tick(25); h.timers.tick(25);
    h.timers.tick(25); h.timers.tick(25); h.timers.tick(25); h.timers.tick(25);
    h.timers.tick(25); h.timers.tick(25); h.timers.tick(25); h.timers.tick(25);
    h.timers.tick(25); h.timers.tick(25); h.timers.tick(25); h.timers.tick(25);
    h.timers.tick(25); h.timers.tick(25); h.timers.tick(25); h.timers.tick(25);
    h.timers.tick(25);
    const levels = h.events.filter((e) => e.type === 'audio-level');
    // 625ms、250ms 间隔 → 0/250/500ms 触发 2 次（首跳 + 链式）
    expect(levels.length).toBe(2);
    // 每次电平在 0..1
    for (const l of levels) {
      expect((l.payload as { level: number }).level).toBeGreaterThanOrEqual(0);
      expect((l.payload as { level: number }).level).toBeLessThanOrEqual(1);
    }
  });

  it('未启动时 finish/cancel 幂等（不抛错不 emit）', async () => {
    const h = makeHarness();
    const engine = createRecordingEngine(h.deps);
    await engine.cancel();
    expect(h.events).toEqual([]);
    expect(engine.status().state).toBe('idle');
  });

  it('waits for delayed MediaRecorder dataavailable + stop before flushing tail chunks', async () => {
    const h = makeHarness();
    let avTailWritten = false;
    let micTailWritten = false;
    h.deps.createRecorder = (stream, track) => {
      const rec: RecorderLike = {
        stream,
        ondataavailable: null,
        start() {},
        pause() {},
        resume() {},
        stop() {
          setTimeout(() => {
            const tail = new Blob([`${track}-tail`]);
            (tail as Blob & { __id?: string }).__id = 'tail';
            rec.ondataavailable?.(tail);
          }, 120);
        },
        stopAndWait() {
          return new Promise<void>((resolve) => {
            setTimeout(() => {
              const tail = new Blob([`${track}-tail`]);
              (tail as Blob & { __id?: string }).__id = 'tail';
              rec.ondataavailable?.(tail);
              if (track === 'av') avTailWritten = true;
              else micTailWritten = true;
              resolve();
            }, 120);
          });
        },
      };
      return rec;
    };
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-delay' });
    const result = await engine.finish();
    expect(avTailWritten).toBe(true);
    expect(micTailWritten).toBe(true);
    expect(result.chunkCount).toBe(2);
    expect(h.written).toContain('av:tail');
    expect(h.written).toContain('mic:tail');
  });

  it('connects web audio to ctx.destination in tab mode but NEVER in screen mode, and resumes suspended AudioContext', () => {
    const audioTrack = { kind: 'audio' };
    const videoTrack = { kind: 'video' };
    class MockStream {
      constructor(private readonly tracks: Array<{ kind: string }>) {}
      getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
      getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
    }
    const destination = { id: 'speaker-destination' };
    const connections: Array<{ source: unknown; target: unknown }> = [];
    const resume = vi.fn(async () => undefined);
    vi.stubGlobal('MediaStream', MockStream);
    vi.stubGlobal('AudioContext', class {
      state = 'suspended';
      destination = destination;
      resume = resume;
      createMediaStreamSource(stream: unknown) {
        return {
          connect(target: unknown) {
            connections.push({ source: stream, target });
          },
        };
      }
      createMediaStreamDestination() {
        return { stream: new MockStream([audioTrack]), disconnect() {} };
      }
      createAnalyser() {
        return { fftSize: 2048, getFloatTimeDomainData() {}, disconnect() {} };
      }
      close() { return Promise.resolve(); }
    });
    try {
      const displayStream = new MockStream([videoTrack, audioTrack]) as unknown as MediaStream;
      const tabStream = new MockStream([videoTrack, audioTrack]) as unknown as MediaStream;
      const micStream = new MockStream([audioTrack]) as unknown as MediaStream;

      buildBrowserAudioGraph({ displayStream, micStream }, { monitorWebAudio: false });
      expect(connections.some((c) => c.target === destination)).toBe(false);
      expect(resume).toHaveBeenCalledTimes(1);

      connections.length = 0;
      buildBrowserAudioGraph({ tabStream, micStream }, { monitorWebAudio: true });
      expect(connections.some((c) => c.target === destination)).toBe(true);
      expect(resume).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('immediately triggers engine-error when ChunkWriter throws QuotaExceededError', async () => {
    const h = makeHarness();
    const quotaError = new DOMException('Quota exceeded', 'QuotaExceededError');
    const sink: ChunkSink = {
      async writeChunk() { throw quotaError; },
      async deleteAll() {},
    };
    const onWriteError = vi.fn();
    const writer = createChunkWriter(sink, sid, { onWriteError });
    h.deps.chunkWriter = writer;
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-quota' });
    h.recoders[0]!.emitChunk('boom');
    await vi.waitFor(() => {
      expect(onWriteError).toHaveBeenCalledTimes(1);
      expect(h.events.some((e) => e.type === 'engine-error')).toBe(true);
    });
    expect(engine.status().state).toBe('failed');
  });

  it('supports silent fallback when microphone is unavailable and allowSilentFallback is true', async () => {
    const h = makeHarness();
    h.deps.getMicStream = async () => {
      throw new DOMException('No mic', 'NotFoundError');
    };
    const engine = createRecordingEngine(h.deps);
    await engine.startTab({ sessionId: sid, streamId: 's-silent', allowSilentFallback: true });
    expect(engine.status().state).toBe('recording');
    expect(h.recoders).toHaveLength(1);
    const result = await engine.finish();
    expect(result.chunkCount).toBe(1);
    expect(engine.status().state).toBe('ready');
  });
});
