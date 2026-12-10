/**
 * 录制引擎编排（用户 Stage 2 指令 §2/§4 + RFC §5.2）。
 *
 * 纯编排层：所有浏览器能力（流获取、AudioContext 图、MediaRecorder、时钟）
 * 通过 EngineDeps 注入——Node 测试用假件驱动编排语义；真实实现见
 * src/media/audioPipeline.ts 与 entrypoints/offscreen/main.ts。
 *
 * 时长语义：durationMs 只累计「非暂停」时间（pause 段不计，测试 RF#3）。
 */
import type { AudioGraph } from './audioPipeline';
import type { ChunkWriter } from './chunkWriter';
import type { RecordingPause } from '../types/schema';
import { CAPTURE_PICKER_CANCELLED, CAPTURE_PICKER_UNAVAILABLE } from '../shared/capturePickerProtocol';

export type EngineState = 'idle' | 'preparing' | 'recording' | 'paused' | 'ready' | 'failed' | 'cancelled';

export interface RecorderLike {
  start(timeslice: number): void;
  pause(): void;
  resume(): void;
  stop(): void;
  stopAndWait?(timeoutMs?: number): Promise<void>;
  stream: MediaStream;
  /** 真实实现挂 ondataavailable 回调；假件直接持有。 */
  ondataavailable?: ((chunk: Blob) => void) | null;
  onerror?: ((error: Error) => void) | null;
}

export interface EngineTimer {
  set(fn: () => void, ms: number): number | void;
  clear(id?: number | void): void;
}

export interface EngineDeps {
  redeemTabStream(streamId: string): Promise<{ tabStream: MediaStream }>;
  getMicStream(deviceId?: string): Promise<{ stream: MediaStream; fellBack: boolean }>;
  getDisplayStream(): Promise<MediaStream>;
  buildGraph(
    input: {
      tabStream?: MediaStream;
      micStream?: MediaStream;
      displayStream?: MediaStream;
      monitorWebAudio?: boolean;
    },
    options?: { monitorWebAudio: boolean },
  ): AudioGraph;
  createRecorder(stream: MediaStream, track: 'av' | 'mic'): RecorderLike;
  chunkWriter: Pick<ChunkWriter, 'push' | 'flush' | 'purge'> & Partial<Pick<ChunkWriter, 'setOnWriteError'>>;
  emit(type: string, payload: unknown): void;
  startCaption?(sessionId: string, track: MediaStreamTrack): () => void;
  now(): number;
  makeTimer(): EngineTimer;
}

const TIMESLICE_MS = 5000;
/** RFC §5.7 纪律：高频流 batch（如 250ms 窗口）——audio-level 250ms 上报一次。 */
const LEVEL_INTERVAL_MS = 250;

interface ActiveSession {
  sessionId: string;
  startedAt: number;
  pauses: RecordingPause[];
  micStream: MediaStream | null;
  avRecorder: RecorderLike;
  micRecorder: RecorderLike | null;
  graph: AudioGraph;
  streams: MediaStream[];
  levelTimer?: ReturnType<EngineTimer['set']>;
  levelLoopRequested: boolean;
  timer: EngineTimer;
  pausedAt: number | null;
  recordedMs: number;
  lastResumeAt: number;
  micMuted: boolean;
  micFallback?: 'silent';
  removeDisplayEndListener?: () => void;
  tabRecording: boolean;
  stopCaption?: () => void;
}

export interface RecordingEngine {
  startTab(input: {
    sessionId: string;
    streamId: string;
    micDeviceId?: string;
    micMutedOrDisabled?: boolean;
    allowSilentFallback?: boolean;
  }): Promise<void>;
  startDisplay(input: {
    sessionId: string;
    micDeviceId?: string;
    micMutedOrDisabled?: boolean;
    allowSilentFallback?: boolean;
  }): Promise<void>;
  pause(): void;
  resume(): void;
  setMicMuted(input: { sessionId: string; muted: boolean }): void;
  videoStream(sessionId: string): MediaStream | undefined;
  finish(): Promise<{ durationMs: number; chunkCount: number }>;
  cancel(): Promise<void>;
  startLevelLoop(): void;
  status(): {
    sessionId: string | null;
    state: EngineState;
    durationMs: number;
    micMuted: boolean;
    micFallback?: 'silent';
  };
}

export function createRecordingEngine(deps: EngineDeps): RecordingEngine {
  let active: ActiveSession | null = null;
  let preparing: { sessionId: string; streams: MediaStream[] } | undefined;
  let ending: Promise<{ durationMs: number; chunkCount: number }> | undefined;
  let state: EngineState = 'idle';
  let chunkCount = 0;

  deps.chunkWriter.setOnWriteError?.((error) => {
    if (!active) return;
    fail(active.sessionId, 'chunk-write-failed', error);
  });

  function fail(sessionId: string, code: string, err: unknown): void {
    state = 'failed';
    cleanupLevelLoop();
    deps.emit('engine-error', {
      sessionId,
      code,
      message: err instanceof Error ? err.message : String(err),
    });
  }

  function cleanupLevelLoop(): void {
    if (active?.levelTimer !== undefined) {
      active.timer.clear(active.levelTimer);
      active.levelTimer = undefined;
    }
  }

  function scheduleLevelLoopIfActive(): void {
    if (!active || !active.levelLoopRequested || active.levelTimer !== undefined) return;
    if (state !== 'recording' || active.micMuted || !active.micStream) return;
    const sessionId = active.sessionId;
    const { timer } = active;
    const tick = (): void => {
      if (!active || state !== 'recording' || active.micMuted || !active.micStream) {
        if (active) active.levelTimer = undefined;
        return;
      }
      const db = active.graph.analyserSampler();
      const level = Math.min(1, Math.max(0, (db + 60) / 60));
      deps.emit('audio-level', { sessionId, level });
      active.levelTimer = timer.set(tick, LEVEL_INTERVAL_MS);
    };
    active.levelTimer = timer.set(tick, LEVEL_INTERVAL_MS);
  }

  async function startStreams(
    {
      sessionId,
      micDeviceId,
      micMutedOrDisabled,
      allowSilentFallback,
    }: {
      sessionId: string;
      micDeviceId?: string;
      micMutedOrDisabled?: boolean;
      allowSilentFallback?: boolean;
    },
    kind: 'tabStream' | 'displayStream',
    getPrimary: () => Promise<MediaStream>,
  ): Promise<void> {
    if (active || preparing) return;
    const streams: MediaStream[] = [];
    const attempt = { sessionId, streams };
    preparing = attempt;
    ending = undefined;
    state = 'preparing';
    let graph: AudioGraph | undefined;
    const recorders: RecorderLike[] = [];
    let phase: 'primary' | 'mic' | 'recorder' = 'primary';
    try {
      const primary = await getPrimary();
      streams.push(primary);
      if (preparing !== attempt) return;
      phase = 'mic';
      let mic: MediaStream | null = null;
      let micFallback: 'silent' | undefined;
      if (micMutedOrDisabled) {
        micFallback = 'silent';
      } else {
        try {
          const acquired = await deps.getMicStream(micDeviceId);
          mic = acquired.stream;
          streams.push(mic);
          if (preparing !== attempt) return;
          if (acquired.fellBack) deps.emit('mic-device-fallback', { sessionId });
        } catch (micErr) {
          const errName = micErr instanceof Error ? micErr.name : '';
          if (allowSilentFallback && (errName === 'NotFoundError' || errName === 'NotAllowedError')) {
            mic = null;
            micFallback = 'silent';
            deps.emit('mic-silent-fallback', { sessionId });
          } else {
            throw micErr;
          }
        }
      }
      if (preparing !== attempt) return;
      phase = 'recorder';
      const monitorWebAudio = kind === 'tabStream';
      graph = deps.buildGraph(
        { [kind]: primary, ...(mic ? { micStream: mic } : {}), monitorWebAudio },
        { monitorWebAudio },
      );
      streams.push(graph.mixedStream);
      if (graph.micOnlyStream) streams.push(graph.micOnlyStream);
      const avRecorder = deps.createRecorder(graph.mixedStream, 'av');
      recorders.push(avRecorder);
      wireRecorder(avRecorder, 'av');
      let micRecorder: RecorderLike | null = null;
      if (mic) {
        micRecorder = deps.createRecorder(graph.micOnlyStream ?? mic, 'mic');
        recorders.push(micRecorder);
        wireRecorder(micRecorder, 'mic');
      }
      avRecorder.start(TIMESLICE_MS);
      micRecorder?.start(TIMESLICE_MS);
      const timer = deps.makeTimer();
      const startedAt = deps.now();
      active = {
        sessionId,
        startedAt,
        pauses: [],
        micStream: mic,
        avRecorder,
        micRecorder,
        graph,
        streams,
        levelLoopRequested: false,
        timer,
        pausedAt: null,
        recordedMs: 0,
        lastResumeAt: startedAt,
        micMuted: micFallback === 'silent',
        ...(micFallback ? { micFallback } : {}),
        tabRecording: kind === 'tabStream',
      };
      preparing = undefined;
      state = 'recording';
      deps.emit('recording-started', {
        sessionId,
        startedAt,
        ...(micFallback ? { micFallback } : {}),
      });
      updateCaption();
      listenForPrimaryVideoEnd(primary, active);
    } catch (err) {
      if (preparing !== attempt) return;
      const name = err instanceof Error ? err.name : '';
      let code = phase === 'mic' ? 'mic-denied' : 'start-failed';
      if (phase === 'primary' && kind === 'displayStream') {
        if (name === 'InvalidStateError' || name === 'SecurityError') code = CAPTURE_PICKER_UNAVAILABLE;
        if (name === 'NotAllowedError' || name === 'AbortError') code = CAPTURE_PICKER_CANCELLED;
      }
      fail(sessionId, code, err);
    } finally {
      if (preparing === attempt) preparing = undefined;
      if (active?.streams !== streams) {
        for (const recorder of recorders) recorder.stop();
        stopTracks(streams);
        graph?.close();
      }
    }
  }

  function listenForPrimaryVideoEnd(primary: MediaStream, current: ActiveSession): void {
    const tracks = primary.getVideoTracks?.() ?? [];
    if (tracks.length === 0) return;
    function onEnded(): void {
      if (active !== current || ending) return;
      void finish().catch((error: unknown) => fail(current.sessionId, 'finish-failed', error));
    }
    for (const track of tracks) track.addEventListener?.('ended', onEnded, { once: true });
    current.removeDisplayEndListener = () => {
      for (const track of tracks) track.removeEventListener?.('ended', onEnded);
    };
    if (tracks.some((track) => track.readyState === 'ended')) onEnded();
  }

  function stopTracks(streams: MediaStream[]): void {
    for (const s of streams) {
      for (const track of s.getTracks?.() ?? []) track.stop();
    }
  }

  async function stopRecorder(recorder: RecorderLike): Promise<void> {
    if (recorder.stopAndWait) {
      await recorder.stopAndWait();
      return;
    }
    recorder.stop();
    await awaitStopSettled();
  }

  async function stopAllAndWait(): Promise<void> {
    if (!active) return;
    active.stopCaption?.();
    active.stopCaption = undefined;
    await Promise.all([
      stopRecorder(active.avRecorder),
      active.micRecorder ? stopRecorder(active.micRecorder) : Promise.resolve(),
    ]);
  }

  function finish(): Promise<{ durationMs: number; chunkCount: number }> {
    if (ending) return ending;
    const current = active;
    if (!current) return Promise.resolve({ durationMs: 0, chunkCount });
    ending = (async () => {
      accrue();
      cleanupLevelLoop();
      const { sessionId, recordedMs: durationMs, pauses } = current;
      endPause(deps.now());
      try {
        await stopAllAndWait();
        await deps.chunkWriter.flush();
      } finally {
        releaseAll();
      }
      state = 'ready';
      deps.emit('recording-finished', { sessionId, durationMs, chunkCount, pauses });
      return { durationMs, chunkCount };
    })();
    return ending;
  }

  function wireRecorder(recorder: RecorderLike, track: 'av' | 'mic'): void {
    recorder.ondataavailable = (chunk: Blob) => {
      if (!active) return;
      deps.chunkWriter.push(track, chunk, Date.now());
      chunkCount += 1;
    };
    recorder.onerror = (error: Error) => {
      if (!active) return;
      fail(active.sessionId, 'recorder-error', error);
    };
  }

  function accrue(): void {
    if (!active || active.pausedAt !== null) return;
    const t = deps.now();
    active.recordedMs += Math.max(0, t - active.lastResumeAt);
    active.lastResumeAt = t;
  }

  function endPause(at: number): void {
    if (!active || active.pausedAt === null) return;
    const startMs = active.pausedAt - active.startedAt;
    active.pauses.push({ startMs, endMs: Math.max(startMs, at - active.startedAt) });
    active.pausedAt = null;
  }

  /**
   * 等 recorder.stop() 的收尾帧投递完。真实 MediaRecorder 在 stop() 后的后续任务里
   * 触发最后一个 ondataavailable——不让步的话 flush/purge 会跑在收尾帧入队之前
   * （finish 丢尾帧 / cancel 清完又落一片）。两轮微任务 + 一次事件循环足以覆盖
   * 浏览器把 dataavailable + stop 两个事件依次派发的实现。
   */
  function awaitStopSettled(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function updateCaption(): void {
    if (!active?.tabRecording) return;
    active.stopCaption?.();
    active.stopCaption = undefined;
    if (state !== 'recording' || active.micMuted || !active.micStream || !deps.startCaption) return;
    const track = active.micStream.getAudioTracks()[0];
    if (track) active.stopCaption = deps.startCaption(active.sessionId, track);
  }

  return {
    async startTab(input) {
      await startStreams(input, 'tabStream', async () => (await deps.redeemTabStream(input.streamId)).tabStream);
    },

    async startDisplay(input) {
      await startStreams(input, 'displayStream', deps.getDisplayStream);
    },

    pause() {
      if (!active || state !== 'recording') return;
      accrue();
      active.pausedAt = deps.now();
      active.avRecorder.pause();
      active.micRecorder?.pause();
      state = 'paused';
      cleanupLevelLoop();
      updateCaption();
      // 引擎确认事件：SW 据此迁移状态机 → popup 显示「已暂停」（真机 bug：曾不发事件，
      // popup 暂停后无变化）。
      deps.emit('recording-paused', { sessionId: active.sessionId });
    },

    resume() {
      if (!active || state !== 'paused') return;
      const at = deps.now();
      endPause(at);
      active.lastResumeAt = at;
      active.avRecorder.resume();
      active.micRecorder?.resume();
      state = 'recording';
      deps.emit('recording-resumed', { sessionId: active.sessionId });
      updateCaption();
      scheduleLevelLoopIfActive();
    },

    setMicMuted(input) {
      if (!active || input.sessionId !== active.sessionId || active.micMuted === input.muted) return;
      if (active.micStream) {
        for (const track of active.micStream.getAudioTracks()) track.enabled = !input.muted;
      }
      active.micMuted = input.muted;
      if (input.muted) cleanupLevelLoop();
      else scheduleLevelLoopIfActive();
      updateCaption();
      deps.emit('mic-muted', input);
    },

    videoStream(sessionId) {
      if (active?.sessionId === sessionId && (state === 'recording' || state === 'paused')) {
        return active.graph.mixedStream;
      }
    },

    finish,

    async cancel() {
      if (preparing) {
        const { sessionId, streams } = preparing;
        preparing = undefined;
        stopTracks(streams.splice(0));
        state = 'cancelled';
        deps.emit('recording-cancelled', { sessionId });
        return;
      }
      if (ending) {
        await ending;
        return;
      }
      if (!active) return;
      const sessionId = active.sessionId;
      cleanupLevelLoop();
      active.removeDisplayEndListener?.();
      try {
        await stopAllAndWait();
        await deps.chunkWriter.purge(); // 取消：彻底清理该会话分片
      } finally {
        releaseAll();
      }
      state = 'cancelled';
      deps.emit('recording-cancelled', { sessionId });
    },

    startLevelLoop() {
      if (!active) return;
      active.levelLoopRequested = true;
      scheduleLevelLoopIfActive();
    },

    status() {
      return {
        sessionId: active?.sessionId ?? preparing?.sessionId ?? null,
        state,
        durationMs: active ? (accrue(), active.recordedMs) : 0,
        micMuted: active?.micMuted ?? false,
        ...(active?.micFallback ? { micFallback: active.micFallback } : {}),
      };
    },
  };

  function releaseAll(): void {
    if (!active) return;
    active.removeDisplayEndListener?.();
    stopTracks(active.streams);
    active.graph.close();
    active = null;
  }
}
