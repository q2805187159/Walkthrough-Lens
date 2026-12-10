import type { CloudAsrConfig } from './types';

export const ASR_PRESETS = {
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'whisper-1',
    protocol: 'openai_compatible',
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    modelId: 'whisper-large-v3-turbo',
    protocol: 'openai_compatible',
  },
  siliconflow: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    modelId: 'FunAudioLLM/SenseVoiceSmall',
    protocol: 'openai_compatible',
  },
  dashscope: {
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelId: 'paraformer-realtime-v2',
    protocol: 'openai_compatible',
  },
  zhipu: {
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelId: 'glm-asr-2512',
    protocol: 'openai_compatible',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com',
    modelId: 'gemini-3.5-flash-lite',
    protocol: 'google_gemini',
  },
} as const satisfies Record<string, CloudAsrConfig>;

export type AsrPreset = keyof typeof ASR_PRESETS | 'custom';

const ASR_MODEL_HINT_RE = /(?:whisper|asr|sensevoice|paraformer|transcribe|audio)/i;

/**
 * 复用已有模型连接做语音转写时的默认转写模型 ID：
 * - Google Gemini 支持同一模型原生音频直转，沿用其主模型 ID；
 * - OpenAI 兼容连接若主模型本身已是 ASR 模型则保留，否则默认 `whisper-1`，
 *   避免把 `gpt-4o` / `glm-4.6v` 盲发到 `/audio/transcriptions` 报 404。
 */
export function defaultReuseAsrModelId(
  profile?: { protocol?: string; modelId?: string },
): string {
  const model = profile?.modelId?.trim() ?? '';
  if (profile?.protocol === 'google_gemini') {
    return model || ASR_PRESETS.gemini.modelId;
  }
  if (model && ASR_MODEL_HINT_RE.test(model)) {
    return model;
  }
  return 'whisper-1';
}
