import { describe, expect, it, vi } from 'vitest';
import {
  downmixAndResampleTo16k,
  findSpeechRegions,
  splitPcmAsWav,
} from '../src/asr/audio';
import {
  LOCAL_WHISPER_CACHE_KEY,
  clearLocalWhisperCache,
  transcribeInWhisperWorker,
  transcribeLocalWaveform,
  type WhisperPipeline,
} from '../src/asr/localWhisper';

it('releases a stalled Whisper worker and gives the user a cloud fallback after 45 seconds', async () => {
  const terminate = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal('Worker', class {
    postMessage = vi.fn();
    terminate = terminate;
  });
  try {
    const pending = transcribeInWhisperWorker({ sessionId: 'test', waveform: new Float32Array(1), durationMs: 1 }, vi.fn());
    void pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(terminate).toHaveBeenCalledOnce();
    await expect(pending).rejects.toThrow(/下载.*云端 ASR/);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe('downmixAndResampleTo16k', () => {
  it('mixes channels to mono and converts the sample count to 16kHz', () => {
    const left = new Float32Array([1, 0, 1, 0]);
    const right = new Float32Array([0, 1, 0, 1]);

    expect(downmixAndResampleTo16k([left, right], 32_000)).toEqual(
      new Float32Array([0.5, 0.5]),
    );
  });

  it('rejects unsupported rates and empty channel input', () => {
    expect(() => downmixAndResampleTo16k([], 48_000)).toThrow(/audio channels/i);
    expect(() => downmixAndResampleTo16k([new Float32Array([1])], 0)).toThrow(
      /sample rate/i,
    );
  });
});

it('encodes mono PCM as bounded WAV parts with sample-accurate offsets', async () => {
  const pcm = new Float32Array(32_001);
  pcm.set([1, -1, 0.5]);
  const parts = splitPcmAsWav(pcm, 1000);
  expect(parts.map(({ startMs, blob }) => [startMs, blob.size])).toEqual([
    [0, 32044],
    [1000, 32044],
    [2000, 46],
  ]);
  const bytes = await parts[0]!.blob.arrayBuffer();
  const data = new DataView(bytes);
  expect(parts[0]!.blob.type).toBe('audio/wav');
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('RIFF');
  expect(data.getUint32(24, true)).toBe(16000);
  expect(data.getUint16(22, true)).toBe(1);
  expect(data.getInt16(44, true)).toBe(32767);
  expect(data.getInt16(46, true)).toBe(-32768);
});

it('isolates speech turns across silences while preserving their PCM offsets', () => {
  const samples = new Float32Array(16_000 * 6);
  samples.fill(0.05, 16_000, 32_000);
  samples.fill(-0.03, 64_000, 80_000);
  expect(findSpeechRegions(samples)).toEqual([
    { start: 14_080, end: 33_920 },
    { start: 62_080, end: 81_920 },
  ]);
  expect(findSpeechRegions(new Float32Array(16_000))).toEqual([]);
});

describe('transcribeLocalWaveform', () => {
  const input = {
    sessionId: '0190a5e6-0000-7000-8000-000000000001',
    waveform: new Float32Array(16_000),
    durationMs: 1_500,
  };

  it('prefers WebGPU and preserves precise Whisper word timestamps and download progress', async () => {
    const devices: string[] = [];
    const progress = vi.fn();
    const pipeline: WhisperPipeline = {
      transcribe: async (_waveform, options) => {
        expect(options).toMatchObject({
          sampling_rate: 16_000,
          return_timestamps: 'word',
        });
        return {
          text: 'Hello 页面。',
          chunks: [
            { text: 'Hello', timestamp: [0.1, 0.4] },
            { text: '页面。', timestamp: [0.7, 1.2] },
          ],
        };
      },
    };
    const segments = await transcribeLocalWaveform(input, {
      supportsWebGPU: true,
      onProgress: progress,
      createPipeline: async (device, reportProgress) => {
        devices.push(device);
        reportProgress({
          status: 'progress',
          file: 'model.onnx',
          progress: 60,
          loaded: 60,
          total: 100,
        });
        return pipeline;
      },
    });

    expect(devices).toEqual(['webgpu']);
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ progress: 60 }));
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      startMs: 100,
      endMs: 1200,
      text: 'Hello 页面。',
      provider: 'local:whisper-tiny:webgpu',
      words: [
        { word: 'Hello', startMs: 100, endMs: 400 },
        { word: '页面。', startMs: 700, endMs: 1200 },
      ],
    });
  });

  it('falls back to WASM when WebGPU pipeline initialization fails', async () => {
    const devices: string[] = [];
    const segments = await transcribeLocalWaveform(input, {
      supportsWebGPU: true,
      createPipeline: async (device) => {
        devices.push(device);
        if (device === 'webgpu') throw new Error('WebGPU initialization failed');
        return { transcribe: async () => ({ text: '本地离线' }) };
      },
    });

    expect(devices).toEqual(['webgpu', 'wasm']);
    expect(segments[0]).toMatchObject({ startMs: 0, endMs: 1500, text: '本地离线' });
    expect(segments[0]?.words).toBeUndefined();
  });

  it('falls back to WASM if WebGPU inference fails after initialization', async () => {
    const devices: string[] = [];
    await transcribeLocalWaveform(input, {
      supportsWebGPU: true,
      createPipeline: async (device) => {
        devices.push(device);
        return {
          transcribe: async () => {
            if (device === 'webgpu') throw new Error('WebGPU inference failed');
            return { text: 'WASM ready' };
          },
        };
      },
    });

    expect(devices).toEqual(['webgpu', 'wasm']);
  });

  it('uses WASM directly when WebGPU is unavailable', async () => {
    const devices: string[] = [];
    await transcribeLocalWaveform(input, {
      supportsWebGPU: false,
      createPipeline: async (device) => {
        devices.push(device);
        return { transcribe: async () => ({ text: '' }) };
      },
    });

    expect(devices).toEqual(['wasm']);
  });

  it('deletes only the dedicated model cache', async () => {
    const deleted: string[] = [];
    await clearLocalWhisperCache({
      delete: async (key) => {
        deleted.push(key);
        return true;
      },
    });

    expect(LOCAL_WHISPER_CACHE_KEY).toBe('walkthrough-lens-whisper-cache');
    expect(deleted).toEqual([LOCAL_WHISPER_CACHE_KEY]);
  });
});
