import { z } from 'zod';
import {
  TranscriptSegmentSchema,
  type TranscriptSegment,
  type WordTiming,
} from '../types/schema';
import { groupTimedWords } from './timing';

export {
  LOCAL_WHISPER_CACHE_KEY, LOCAL_WHISPER_MODEL_ID,
  clearLocalWhisperCache, getLocalWhisperCacheStatus, markLocalWhisperCacheReady,
  type BrowserCacheStorage,
} from './whisperCache';

export type WhisperDevice = 'webgpu' | 'wasm';

export interface WhisperWordChunk {
  text?: string;
  timestamp?: [number | null, number | null];
}

export interface WhisperOutput {
  text?: string;
  chunks?: WhisperWordChunk[];
}

export interface WhisperProgressInfo {
  status?: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

export interface WhisperPipeline {
  transcribe(
    waveform: Float32Array,
    options: {
      sampling_rate: 16_000;
      return_timestamps: 'word';
      chunk_length_s: 30;
      stride_length_s: 5;
    },
  ): Promise<WhisperOutput>;
}

export interface LocalWhisperInput {
  sessionId: string;
  waveform: Float32Array;
  durationMs: number;
}

export interface LocalWhisperDependencies {
  supportsWebGPU: boolean;
  createPipeline(
    device: WhisperDevice,
    onProgress: (progress: WhisperProgressInfo) => void,
  ): Promise<WhisperPipeline>;
  onProgress?: (progress: WhisperProgressInfo) => void;
}

const INFERENCE_OPTIONS = {
  sampling_rate: 16_000 as const,
  return_timestamps: 'word' as const,
  chunk_length_s: 30 as const,
  stride_length_s: 5 as const,
};

function timestampMs(
  value: number | null | undefined,
  durationMs: number,
): number | undefined {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0)
    return undefined;
  return Math.min(durationMs, Math.round(value * 1000));
}

function makeTranscriptSegments(
  input: LocalWhisperInput,
  output: WhisperOutput,
  device: WhisperDevice,
): TranscriptSegment[] {
  const provider = `local:whisper-tiny:${device}`;
  const words = (output.chunks ?? []).flatMap((chunk): WordTiming[] => {
    const word = chunk.text?.trim();
    const startMs = timestampMs(chunk.timestamp?.[0], input.durationMs);
    const endMs = timestampMs(chunk.timestamp?.[1], input.durationMs);
    if (!word || startMs === undefined || endMs === undefined || endMs < startMs)
      return [];
    return [{ word, startMs, endMs }];
  });

  if (words.length === 0) {
    const text = output.text?.trim();
    return text
      ? [
          TranscriptSegmentSchema.parse({
            id: crypto.randomUUID(),
            sessionId: input.sessionId,
            startMs: 0,
            endMs: input.durationMs,
            text,
            provider,
          }),
        ]
      : [];
  }

  return groupTimedWords(words).map((segment) =>
    TranscriptSegmentSchema.parse({
      id: crypto.randomUUID(),
      sessionId: input.sessionId,
      ...segment,
      provider,
    }),
  );
}

export async function transcribeLocalWaveform(
  input: LocalWhisperInput,
  dependencies: LocalWhisperDependencies,
): Promise<TranscriptSegment[]> {
  if (input.waveform.length === 0)
    throw new Error('[wl:asr] local Whisper waveform is empty');
  if (!Number.isFinite(input.durationMs) || input.durationMs < 0) {
    throw new Error('[wl:asr] audio duration must be a non-negative finite number');
  }
  const devices: WhisperDevice[] = dependencies.supportsWebGPU
    ? ['webgpu', 'wasm']
    : ['wasm'];
  let lastError: unknown;

  for (const device of devices) {
    try {
      const pipeline = await dependencies.createPipeline(
        device,
        dependencies.onProgress ?? (() => undefined),
      );
      const output = await pipeline.transcribe(input.waveform, INFERENCE_OPTIONS);
      return makeTranscriptSegments(input, output, device);
    } catch (error) {
      lastError = error;
      if (device === 'wasm') break;
    }
  }

  throw new Error(
    `[wl:asr] 本地 Whisper 转写失败：${lastError instanceof Error ? lastError.message : String(lastError)}`,
    { cause: lastError },
  );
}

export const WhisperWorkerInputSchema = z.object({
  sessionId: z.uuid(),
  waveform: z.instanceof(Float32Array),
  durationMs: z.number().int().nonnegative(),
});

const WorkerOutputSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('progress'),
    progress: z.object({
      status: z.string().optional(),
      file: z.string().optional(),
      progress: z.number().optional(),
    }),
  }),
  z.object({ type: z.literal('result'), transcripts: z.array(TranscriptSegmentSchema) }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);

export function transcribeInWhisperWorker(
  input: LocalWhisperInput,
  onProgress: (progress: WhisperProgressInfo) => void,
  signal?: AbortSignal,
): Promise<TranscriptSegment[]> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const worker = new Worker(new URL('./whisper.worker.ts', import.meta.url), {
    type: 'module',
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    let ready = false;
    let preparation: ReturnType<typeof setTimeout> | undefined;
    function watchPreparation() {
      clearTimeout(preparation);
      if (ready) return;
      preparation = setTimeout(() => finish(
        new Error('Whisper 模型下载或加载超时。请检查网络连接，或切换到云端 ASR。'),
      ), 45_000);
    }
    const timeout = setTimeout(
      () => finish(new Error('本地 Whisper 转写超时')),
      15 * 60_000,
    );
    function finish(result: TranscriptSegment[] | Error) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      clearTimeout(preparation);
      clearTimeout(timeout);
      worker.terminate();
      if (result instanceof Error) reject(result);
      else resolve(result);
    }
    function abort() {
      finish(new DOMException('已停止本地转写', 'AbortError'));
    }
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<unknown>) => {
      const result = WorkerOutputSchema.safeParse(event.data);
      if (!result.success) return finish(new Error('本地 Whisper 响应无效'));
      const message = result.data;
      if (message.type === 'progress') {
        if (message.progress.status === 'ready') ready = true;
        watchPreparation();
        onProgress(message.progress);
      }
      else if (message.type === 'result') finish(message.transcripts);
      else finish(new Error(message.message));
    };
    worker.onerror = (event) =>
      finish(new Error(event.message || '本地 Whisper Worker 加载失败'));
    try {
      watchPreparation();
      worker.postMessage(input, [input.waveform.buffer]);
    } catch {
      finish(new Error('本地 PCM 无法传递给 Whisper Worker'));
    }
  });
}

export function preloadLocalWhisperInWorker(
  onProgress: (progress: WhisperProgressInfo) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const worker = new Worker(new URL('./whisper.worker.ts', import.meta.url), {
    type: 'module',
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function refreshTimeout() {
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          finish(
            new Error(
              '本地 Whisper 模型下载超时。国内无代理环境建议切换到「独立云端」ASR。',
            ),
          ),
        90_000,
      );
    }
    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(error);
      else resolve();
    }
    function abort() {
      finish(new DOMException('已取消本地模型预下载', 'AbortError'));
    }
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<unknown>) => {
      const result = WorkerOutputSchema.safeParse(event.data);
      if (!result.success) return finish(new Error('本地 Whisper 响应无效'));
      const message = result.data;
      if (message.type === 'progress') {
        refreshTimeout();
        onProgress(message.progress);
      } else if (message.type === 'result') {
        finish();
      } else {
        finish(new Error(message.message));
      }
    };
    worker.onerror = (event) =>
      finish(new Error(event.message || '本地 Whisper Worker 加载失败'));
    try {
      refreshTimeout();
      worker.postMessage({ action: 'warmup' });
    } catch {
      finish(new Error('无法启动本地 Whisper 预下载'));
    }
  });
}
