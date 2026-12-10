/**
 * Offscreen 引擎宿主装配工厂（与 background/wiring.ts 同纪律：可在 Node 中完整驱动）。
 *
 * 唯一职责：把 wl/media 命令信封翻译成 RecordingEngine 调用，并把引擎事件
 * 以信封回 SW。所有浏览器能力（流获取 / AudioContext 图 / MediaRecorder / 时钟 /
 * IndexedDB sink）通过 OffscreenBinding 注入——entrypoint 提供真实实现，
 * 测试提供假件。分片 writer 在每次 start 时按会话重建（评审 C-2：sessionId 绑定）。
 */
import { z } from 'zod';
import { createChunkWriter, type ChunkSink, type ChunkWriter } from '../media/chunkWriter';
import { createRecordingEngine, type EngineDeps, type EngineTimer, type RecordingEngine } from '../media/recordingEngine';
import type { AudioGraph } from '../media/audioPipeline';
import { listMediaChunks, type ScreenshotRecord, type Storage } from '../storage/db';
import { CancelArtifactProcessingSchema, ExtractAnalysisSchema, ExtraFrameRequestSchema, PrepareAudioSchema, type AnalysisResult, type PreparedAudio } from '../shared/analysisProtocol';
import { decodeAudioBlobTo16kMono, splitPcmAsWav } from '../asr/audio';
import { transcribeInWhisperWorker } from '../asr/localWhisper';
import { processSession } from './sessionProcessor';
import { extractFrameAt, extractSessionKeyframes, sessionArtifactLock } from './keyframeExtractor';
import { mergeChunksToBlob } from './blobMerge';
import {
  AnnotationCaptureRequestSchema,
  EngineControlSchema,
  SetMicMutedSchema,
  StartDisplayCaptureSchema,
  StartTabCaptureSchema,
  StopSessionSchema,
  makeEnvelope,
  parseEnvelope,
} from '../shared/protocol';

export interface OffscreenBinding {
  /** 流获取（真实：getUserMedia / getDisplayMedia） */
  redeemTabStream(streamId: string): Promise<{ tabStream: MediaStream }>;
  getMicStream(deviceId?: string): Promise<{ stream: MediaStream; fellBack: boolean }>;
  getDisplayStream(): Promise<MediaStream>;
  buildGraph(input: Parameters<EngineDeps['buildGraph']>[0]): AudioGraph;
  createRecorder: EngineDeps['createRecorder'];
  now(): number;
  makeTimer(): EngineTimer;
  /** 引擎事件回 SW */
  emit(type: string, payload: unknown): void;
  startCaption?: EngineDeps['startCaption'];
  /** 分片持久化（真实：IndexedDB） */
  chunkSink: ChunkSink;
  grabFrame?(stream: MediaStream): Promise<Pick<ScreenshotRecord, 'original' | 'width' | 'height'> | undefined>;
  saveScreenshot?(frame: ScreenshotRecord): Promise<boolean>;
  processArtifacts?(request: z.infer<typeof ExtractAnalysisSchema>, signal?: AbortSignal): Promise<void>;
  prepareCloudAudio?(request: z.infer<typeof PrepareAudioSchema>): Promise<PreparedAudio>;
  /** 诊断开关：禁用 audio-level 心跳（用于定位高频消息对 onMessage 响应的干扰） */
  disableLevelLoop?: boolean;
}

export interface OffscreenWiring {
  /**
   * 挂到 runtime.onMessage。**对不处理的消息同步返回 undefined（不是 Promise）**：
   * Chrome 在多上下文投递时，任一上下文的 async listener 若先 resolve 为 undefined，
   * 会让整体响应变为 null，抢掉真正应答的上下文（真机 popup 闪烁 bug 的根因）。
   */
  onMessage(raw: unknown, fromBackground?: boolean): Promise<unknown> | undefined;
  /** 当前引擎状态（测试/诊断用） */
  status(): ReturnType<RecordingEngine['status']>;
  /**
   * 就绪握手：**必须在 onMessage 已挂到 runtime.onMessage 之后调用**。
   * SW 新建 offscreen 后会等这条 engine-ready 再发命令——否则文档顶层还在
   * await openWalkthroughDB() 时发来的命令会丢（Receiving end does not exist）。
   */
  signalReady(): void;
}

export function createOffscreenWiring(binding: OffscreenBinding): OffscreenWiring {
  const processingJobs = new Map<string, { sessionId: string; controller: AbortController }>();
  let engine: RecordingEngine = createRecordingEngine(makeDeps(createChunkWriter(binding.chunkSink, 'unbound')));
  let chunkWriter: ChunkWriter = createChunkWriter(binding.chunkSink, 'unbound');

  function makeDeps(writer: ChunkWriter): EngineDeps {
    return {
      redeemTabStream: binding.redeemTabStream,
      getMicStream: binding.getMicStream,
      getDisplayStream: binding.getDisplayStream,
      buildGraph: binding.buildGraph,
      createRecorder: binding.createRecorder,
      chunkWriter: writer,
      emit: binding.emit,
      startCaption: binding.startCaption,
      now: binding.now,
      makeTimer: binding.makeTimer,
    };
  }

  /** 每次启动都按会话重建 writer 与引擎：分片 sessionId 绑定真实会话（评审 C-2）。 */
  function restartFor(sessionId: string): RecordingEngine {
    chunkWriter = createChunkWriter(binding.chunkSink, sessionId);
    engine = createRecordingEngine(makeDeps(chunkWriter));
    return engine;
  }

  function safeParseOrWarn<T>(schema: z.ZodType<T>, payload: unknown, type: string): T | null {
    const r = schema.safeParse(payload);
    if (!r.success) {
      console.warn(`[wl:offscreen] 丢弃 payload 不合法的命令 ${type}：${r.error.message}`);
      return null;
    }
    return r.data;
  }

  return {
    /**
     * **同步**函数：对不处理的消息同步返回 undefined（不返回 Promise）。
     * 真机 bug（popup 录制中闪烁）根因：popup 发的 get-status 会同时投递给 SW 和 offscreen；
     * offscreen 若返回 Promise<undefined>，Chrome 在该 Promise 先 resolve 时把整体响应
     * 定为 null，不再等 SW 主 listener 的真实响应。只有真正处理的 wl/media 命令才返回 Promise。
     */
    onMessage(raw, fromBackground): Promise<unknown> | undefined {
      let env: ReturnType<typeof parseEnvelope>;
      try {
        env = parseEnvelope(raw);
      } catch {
        return undefined;
      }
      if (env.channel !== 'wl/media') return undefined; // 同步 undefined：不参与响应竞争
      if (env.type === 'extract-frame-at') {
        const request = ExtraFrameRequestSchema.safeParse(env.payload);
        if (!fromBackground || !request.success) return undefined;
        return extractFrameAt(request.data.sessionId, request.data.timestampMs)
          .then((frame) => frame && { screenshotId: frame.id, width: frame.width, height: frame.height });
      }
      if (env.type === 'prepare-asr-audio') {
        const request = PrepareAudioSchema.safeParse(env.payload);
        if (!fromBackground || !request.success || !binding.prepareCloudAudio) return undefined;
        return binding.prepareCloudAudio(request.data);
      }
      if (env.type === 'cancel-artifact-processing') {
        const request = CancelArtifactProcessingSchema.safeParse(env.payload);
        if (!fromBackground || !request.success) return undefined;
        const job = processingJobs.get(request.data.requestId);
        if (job?.sessionId !== request.data.sessionId) return Promise.resolve(false);
        job.controller.abort();
        return Promise.resolve(true);
      }
      if (env.type === 'process-artifacts') {
        const request = ExtractAnalysisSchema.safeParse(env.payload);
        if (!fromBackground || !request.success || !binding.processArtifacts) return undefined;
        const { state } = engine.status();
        if (state === 'preparing' || state === 'recording' || state === 'paused') {
          return Promise.resolve({ ok: false, error: '请先完成当前录制' } satisfies AnalysisResult);
        }
        const { requestId, sessionId } = request.data;
        if (requestId && processingJobs.has(requestId)) {
          return Promise.resolve({ ok: false, error: '处理请求已在运行' } satisfies AnalysisResult);
        }
        const controller = requestId ? new AbortController() : undefined;
        if (requestId && controller) processingJobs.set(requestId, { sessionId, controller });
        const result = controller ? binding.processArtifacts(request.data, controller.signal) : binding.processArtifacts(request.data);
        return result.then(
          () => (controller?.signal.aborted ? { ok: false, error: '已停止处理' } : { ok: true }) satisfies AnalysisResult,
          (error: unknown) => ({
            ok: false, error: error instanceof Error ? error.message : '录制处理失败',
          } satisfies AnalysisResult),
        ).finally(() => { if (requestId) processingJobs.delete(requestId); });
      }
      if (!(env.type === 'start-tab-capture' || env.type === 'start-display-capture' ||
        env.type === 'pause' || env.type === 'resume' || env.type === 'set-mic-muted' ||
        env.type === 'capture-annotation' || env.type === 'stop-session' ||
        env.type === 'get-engine-status' || env.type === 'probe-mic')) return undefined;

      return (async () => {
        switch (env.type) {
        case 'start-tab-capture': {
          const p = safeParseOrWarn(StartTabCaptureSchema, env.payload, env.type);
          if (!p) return true;
          await restartFor(p.sessionId).startTab(p);
          if (!binding.disableLevelLoop) engine.startLevelLoop();
          return true;
        }
        case 'start-display-capture': {
          const p = safeParseOrWarn(StartDisplayCaptureSchema, env.payload, env.type);
          if (!p) return true;
          await restartFor(p.sessionId).startDisplay(p);
          if (!binding.disableLevelLoop) engine.startLevelLoop();
          return true;
        }
        case 'pause': {
          const p = safeParseOrWarn(EngineControlSchema, env.payload, env.type);
          if (!p) return true;
          engine.pause();
          return true;
        }
        case 'resume': {
          const p = safeParseOrWarn(EngineControlSchema, env.payload, env.type);
          if (!p) return true;
          engine.resume();
          return true;
        }
        case 'set-mic-muted': {
          const p = safeParseOrWarn(SetMicMutedSchema, env.payload, env.type);
          if (!p) return true;
          engine.setMicMuted(p);
          return true;
        }
        case 'capture-annotation': {
          const request = safeParseOrWarn(AnnotationCaptureRequestSchema, env.payload, env.type);
          if (!request || !binding.grabFrame || !binding.saveScreenshot) return undefined;
          const stream = engine.videoStream(request.sessionId);
          if (!stream) return undefined;
          const frame = await binding.grabFrame(stream);
          if (!frame || engine.videoStream(request.sessionId) !== stream) return undefined;
          const screenshotId = crypto.randomUUID();
          const saved = await binding.saveScreenshot({
            ...frame,
            id: screenshotId,
            sessionId: request.sessionId,
            timestampMs: request.timestampMs ?? engine.status().durationMs,
            mimeType: 'image/png',
          });
          return saved ? { screenshotId, width: frame.width, height: frame.height } : undefined;
        }
        case 'stop-session': {
          const p = safeParseOrWarn(StopSessionSchema, env.payload, env.type);
          if (!p) return true;
          // 返回 true 作为完成信号：await 引擎清理（flush/purge）完成后才 resolve，
          // SW 据此再关 offscreen（评审 I-2：消灭消息竞态）。
          if (p.reason === 'finish') await engine.finish();
          else await engine.cancel();
          return true;
        }
        case 'get-engine-status':
          return engine.status();
        case 'probe-mic': {
          // 诊断命令：报告本上下文的麦克风权限态与 getUserMedia 结果（权限链路排查用）。
          const perm = await navigator.permissions
            .query({ name: 'microphone' })
            .then((p) => p.state)
            .catch((e: Error) => 'ERR:' + e.message);
          try {
            const { stream } = await binding.getMicStream();
            stream.getTracks().forEach((t) => t.stop());
            return { perm, gum: 'ok' };
          } catch (e) {
            return { perm, gum: 'ERR:' + (e as Error).name + ':' + (e as Error).message };
          }
        }
        default:
          return undefined; // 未知 wl/media 类型：不处理
      }
      })();
    },

    status() {
      return engine.status();
    },

    signalReady() {
      binding.emit('engine-ready', {});
    },
  };
}

/** 引擎事件信封（真实 entrypoint 的 emit 实现用）。 */
export function engineEventEnvelope(type: string, payload: unknown) {
  return makeEnvelope('wl/media', type, payload);
}

export function createOffscreenArtifactProcessor(
  storage: Storage,
  emit: OffscreenBinding['emit'],
): NonNullable<OffscreenBinding['processArtifacts']> {
  return async ({ sessionId, transcripts, requestId }, signal) => {
    const heartbeat = globalThis.setInterval(() => emit('analysis-keepalive', {}), 20_000);
    try {
      await navigator.locks.request(sessionArtifactLock(sessionId), { signal }, () => processSession(storage, sessionId, {
        async transcribe({ session, audio }) {
          if (transcripts) return transcripts;
          const waveform = await decodeAudioBlobTo16kMono(audio);
          signal?.throwIfAborted();
          return transcribeInWhisperWorker({ sessionId, waveform, durationMs: session.durationMs }, (progress) => {
            if (!['ready', 'progress_total', 'download', 'transcribing'].includes(progress.status ?? '')) return;
            const phase = progress.status === 'ready' || progress.status === 'transcribing' ? 'transcribing' : undefined;
            emit('asr-progress', { sessionId, file: progress.file, progress: progress.progress, phase });
          }, signal);
        },
        extractKeyframes: ({ session, events, transcripts: segments }) => {
          if (requestId) emit('analysis-stage', { sessionId, requestId, stage: 'keyframes' });
          return extractSessionKeyframes(storage, session, events, segments, { signal });
        },
      }, signal));
    } finally {
      globalThis.clearInterval(heartbeat);
    }
  };
}

const activePreparedAudioUrls = new Set<string>();

export function revokePreparedAudioUrls(urls?: Iterable<string>): void {
  const list = urls ? [...urls] : [...activePreparedAudioUrls];
  for (const url of list) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already revoked URLs.
    }
    activePreparedAudioUrls.delete(url);
  }
}

export async function prepareOffscreenCloudAudio(
  storage: Storage,
  { sessionId, maxDurationMs }: z.infer<typeof PrepareAudioSchema>,
): Promise<PreparedAudio> {
  revokePreparedAudioUrls();
  let chunks = await listMediaChunks(storage, sessionId, 'mic');
  if (chunks.length === 0) {
    chunks = await listMediaChunks(storage, sessionId, 'av');
  }
  const { blob } = mergeChunksToBlob(chunks);
  const waveform = await decodeAudioBlobTo16kMono(blob);
  // Blob URLs live only as long as this Offscreen Document. Runtime messaging carries metadata.
  return splitPcmAsWav(waveform, maxDurationMs).map(({ blob: wav, ...part }) => {
    const url = URL.createObjectURL(wav);
    activePreparedAudioUrls.add(url);
    return { ...part, url };
  });
}
