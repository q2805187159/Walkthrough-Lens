import {
  env,
  pipeline,
  Tensor,
  type AutomaticSpeechRecognitionPipeline,
} from '@huggingface/transformers';
import { z } from 'zod';
import { findSpeechRegions } from './audio';
import {
  LOCAL_WHISPER_CACHE_KEY,
  LOCAL_WHISPER_MODEL_ID,
  WhisperWorkerInputSchema,
  markLocalWhisperCacheReady,
  transcribeLocalWaveform,
  type WhisperWordChunk,
} from './localWhisper';

env.useBrowserCache = true;
env.cacheKey = LOCAL_WHISPER_CACHE_KEY;
env.useWasmCache = false;
env.allowLocalModels = false;
const wasm = env.backends.onnx.wasm;
if (wasm) {
  // An empty override selects the bundled ONNX factory and its Vite-emitted WASM.
  wasm.wasmPaths = {};
  wasm.numThreads = 1;
  wasm.proxy = false;
}

const LanguageConfigSchema = z.object({
  decoder_start_token_id: z.number().int().nonnegative(),
  lang_to_id: z.record(z.string(), z.number().int().nonnegative()),
});

async function detectLanguage(
  transcriber: AutomaticSpeechRecognitionPipeline,
  pcm: Float32Array,
  config: z.infer<typeof LanguageConfigSchema>,
) {
  const features = await transcriber.processor(pcm);
  const decoder = new Tensor('int64', [BigInt(config.decoder_start_token_id)], [1, 1]);
  let result: { logits: Tensor } | undefined;
  try {
    result = (await transcriber.model({
      input_features: features.input_features,
      decoder_input_ids: decoder,
    })) as { logits: Tensor };
    const logits = result.logits.data;
    const languages = Object.entries(config.lang_to_id);
    let bestLanguage = 'en';
    let bestScore = -Infinity;
    for (const [token, id] of languages) {
      const score = Number(logits[id]);
      if (score <= bestScore || !Number.isFinite(score)) continue;
      bestScore = score;
      bestLanguage = token.slice(2, -2);
    }
    return bestLanguage;
  } finally {
    decoder.dispose();
    if (features.input_features instanceof Tensor) features.input_features.dispose();
    for (const tensor of Object.values(result ?? {})) {
      if (tensor instanceof Tensor) tensor.dispose();
    }
  }
}

const WarmupRequestSchema = z.object({ action: z.literal('warmup') });

globalThis.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (WarmupRequestSchema.safeParse(event.data).success) {
    void (async () => {
      const devices: Array<'webgpu' | 'wasm'> = 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm'];
      let lastError: unknown;
      for (const device of devices) {
        try {
          const transcriber = await pipeline(
            'automatic-speech-recognition',
            LOCAL_WHISPER_MODEL_ID,
            {
              device,
              dtype: 'q8',
              progress_callback: (progress) =>
                globalThis.postMessage({ type: 'progress', progress }),
            },
          );
          await markLocalWhisperCacheReady().catch(() => undefined);
          await transcriber.dispose().catch(() => undefined);
          globalThis.postMessage({ type: 'result', transcripts: [] });
          return;
        } catch (error) {
          lastError = error;
          if (device === 'wasm') break;
        }
      }
      globalThis.postMessage({
        type: 'error',
        message: lastError instanceof Error ? lastError.message : '本地 Whisper 模型预下载失败',
      });
    })();
    return;
  }
  const input = WhisperWorkerInputSchema.safeParse(event.data);
  if (!input.success) {
    globalThis.postMessage({ type: 'error', message: '本地语音输入无效' });
    return;
  }
  const regions = findSpeechRegions(input.data.waveform);
  if (regions.length === 0) {
    globalThis.postMessage({ type: 'result', transcripts: [] });
    return;
  }
  void transcribeLocalWaveform(input.data, {
    supportsWebGPU: 'gpu' in navigator,
    onProgress: (progress) => globalThis.postMessage({ type: 'progress', progress }),
    async createPipeline(device, reportProgress) {
      const transcriber = await pipeline(
        'automatic-speech-recognition',
        LOCAL_WHISPER_MODEL_ID,
        {
          device,
          dtype: 'q8',
          progress_callback: reportProgress,
        },
      );
      await markLocalWhisperCacheReady().catch(() => undefined);
      return {
        async transcribe(waveform, options) {
          try {
            const config = LanguageConfigSchema.parse(
              transcriber.model.generation_config,
            );
            const texts: string[] = [];
            const chunks: WhisperWordChunk[] = [];
            for (const [index, { start, end }] of regions.entries()) {
              reportProgress({ status: 'transcribing', progress: 100 * index / regions.length });
              const pcm = waveform.subarray(start, end);
              const language = await detectLanguage(transcriber, pcm, config);
              const output = await transcriber(pcm, {
                ...options,
                language,
                task: 'transcribe',
              });
              const result = Array.isArray(output) ? output[0] : output;
              if (!result) continue;
              texts.push(result.text);
              const offset = start / options.sampling_rate;
              for (const chunk of result.chunks ?? []) {
                const [from, to] = chunk.timestamp;
                chunks.push({
                  text: chunk.text,
                  timestamp: [
                    from == null ? null : offset + from,
                    to == null
                      ? null
                      : offset + Math.min(to, pcm.length / options.sampling_rate),
                  ],
                });
              }
            }
            reportProgress({ status: 'transcribing', progress: 100 });
            return { text: texts.join(' '), chunks };
          } finally {
            await transcriber.dispose().catch(() => undefined);
          }
        },
      };
    },
  }).then(
    (transcripts) => globalThis.postMessage({ type: 'result', transcripts }),
    (error: Error) => globalThis.postMessage({ type: 'error', message: error.message }),
  );
});
