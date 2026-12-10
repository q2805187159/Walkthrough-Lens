/**
 * Zero-dependency dual-track token estimator for multimodal Agent contexts.
 *
 * Track A: Fast local heuristic calibrated for CJK vs ASCII/code text and
 * provider-specific VLM image tiling (Gemini flat tiles vs OpenAI 512px grid).
 * Track B: Online calibration ratio anchored to the most recent real provider
 * `usage.input` / `usageMetadata.promptTokenCount` observation.
 */
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT_TOKENS, type ModelProfile } from '../types/schema';

export const MIN_EFFECTIVE_INPUT_BUDGET = 4_096;

const CJK_CHAR_RE = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u;
const CODE_PUNCT_RE = /[{}[\]()<>;:=+*/\\|`~@#$%^&]/;

export interface ImageTokenInput {
  mimeType?: string;
  data?: string;
  width?: number;
  height?: number;
}

export interface EffectiveInputBudget {
  contextWindow: number;
  maxOutputTokens: number;
  safetyReserveTokens: number;
  effectiveInputBudget: number;
}

export interface MessagesTokenStats {
  totalTokens: number;
  textTokens: number;
  imageTokens: number;
  imageCount: number;
  messageCount: number;
}

export interface RealUsageCalibration {
  inputTokens: number;
  estimatedAtCapture: number;
}

export function estimateTextTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  let weighted = 0;
  for (const ch of trimmed) {
    if (CJK_CHAR_RE.test(ch)) {
      weighted += 1.35;
    } else if (CODE_PUNCT_RE.test(ch)) {
      weighted += 0.48;
    } else if (ch === ' ' || ch === '\n' || ch === '\t') {
      weighted += 0.18;
    } else {
      weighted += 0.28;
    }
  }
  return Math.max(1, Math.ceil(weighted));
}

export function estimateImageTokens(
  image: ImageTokenInput,
  protocol: ModelProfile['protocol'] = 'openai_compatible',
): number {
  const byteSize = image.data ? Math.floor((image.data.length * 3) / 4) : 0;

  if (protocol === 'google_gemini') {
    const highResByDim =
      typeof image.width === 'number' &&
      typeof image.height === 'number' &&
      Math.max(image.width, image.height) > 1_280;
    const highResByBytes = byteSize > 250_000;
    return highResByDim || highResByBytes ? 516 : 258;
  }

  if (
    typeof image.width === 'number' &&
    typeof image.height === 'number' &&
    image.width > 0 &&
    image.height > 0
  ) {
    // OpenAI / OpenAI-compatible 512px tile formula (scaled down to fit 2048px / shortest side 768px)
    let w = image.width;
    let h = image.height;
    const maxDim = Math.max(w, h);
    if (maxDim > 2_048) {
      const scale = 2_048 / maxDim;
      w *= scale;
      h *= scale;
    }
    const minDim = Math.min(w, h);
    if (minDim > 768) {
      const scale = 768 / minDim;
      w *= scale;
      h *= scale;
    }
    const tiles = Math.max(1, Math.ceil(w / 512) * Math.ceil(h / 512));
    return 85 + 170 * tiles;
  }

  if (byteSize <= 40_000) return 425;
  if (byteSize <= 150_000) return 765;
  return 1_105;
}

function estimateSingleMessageParts(
  message: AgentMessage,
  protocol: ModelProfile['protocol'],
): { textTokens: number; imageTokens: number; imageCount: number } {
  let textTokens = 6; // per-message framing overhead
  let imageTokens = 0;
  let imageCount = 0;

  const role = (message as { role: string }).role;
  if (role === 'compaction') {
    const summary = (message as { summary?: unknown }).summary;
    if (typeof summary === 'string') textTokens += estimateTextTokens(summary) + 20;
    return { textTokens, imageTokens, imageCount };
  }

  if (message.role === 'system') {
    const text =
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => part.text).join('\n');
    textTokens += estimateTextTokens(text);
    if (Array.isArray(message.toolsAdded) && message.toolsAdded.length > 0) {
      textTokens += estimateTextTokens(JSON.stringify(message.toolsAdded));
    }
    return { textTokens, imageTokens, imageCount };
  }

  if (message.role === 'user') {
    if (typeof message.content === 'string') {
      textTokens += estimateTextTokens(message.content);
    } else {
      for (const part of message.content) {
        if (part.type === 'text') {
          textTokens += estimateTextTokens(part.text);
        } else if (part.type === 'image') {
          imageCount += 1;
          imageTokens += estimateImageTokens(part, protocol);
        }
      }
    }
    return { textTokens, imageTokens, imageCount };
  }

  if (message.role === 'assistant') {
    for (const block of message.content) {
      if (block.type === 'text') {
        textTokens += estimateTextTokens(block.text);
      } else if (block.type === 'thinking') {
        textTokens += estimateTextTokens(block.thinking);
      } else if (block.type === 'toolCall') {
        textTokens += 12 + estimateTextTokens(block.name);
        try {
          textTokens += estimateTextTokens(JSON.stringify(block.arguments ?? {}));
        } catch {
          textTokens += 32;
        }
      }
    }
    return { textTokens, imageTokens, imageCount };
  }

  if (message.role === 'toolResult') {
    textTokens += 8 + estimateTextTokens(message.toolName ?? '');
    for (const part of message.content) {
      if (part.type === 'text') {
        textTokens += estimateTextTokens(part.text);
      } else if (part.type === 'image') {
        imageCount += 1;
        imageTokens += estimateImageTokens(part, protocol);
      }
    }
    return { textTokens, imageTokens, imageCount };
  }

  return { textTokens, imageTokens, imageCount };
}

export function estimateMessageTokens(
  message: AgentMessage,
  protocol: ModelProfile['protocol'] = 'openai_compatible',
): number {
  const parts = estimateSingleMessageParts(message, protocol);
  return parts.textTokens + parts.imageTokens;
}

export function estimateMessagesTokens(
  messages: ReadonlyArray<AgentMessage>,
  protocol: ModelProfile['protocol'] = 'openai_compatible',
): MessagesTokenStats {
  let textTokens = 0;
  let imageTokens = 0;
  let imageCount = 0;

  for (const message of messages) {
    const parts = estimateSingleMessageParts(message, protocol);
    textTokens += parts.textTokens;
    imageTokens += parts.imageTokens;
    imageCount += parts.imageCount;
  }

  return {
    totalTokens: textTokens + imageTokens,
    textTokens,
    imageTokens,
    imageCount,
    messageCount: messages.length,
  };
}

export function resolveModelContextWindow(
  profile: Pick<ModelProfile, 'modelId' | 'protocol' | 'capabilities'> & { baseUrl?: string },
): number {
  const explicit = profile.capabilities?.contextWindow;
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 4_096) {
    return Math.round(explicit);
  }
  const model = profile.modelId.toLowerCase();
  if (profile.protocol === 'google_gemini' || model.includes('gemini')) return 1_000_000;
  if (profile.protocol === 'xai_grok' || model.includes('grok')) return 256_000;
  if (model.includes('claude')) return 200_000;
  if (model.includes('deepseek')) return 64_000;
  if (profile.baseUrl && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?/i.test(profile.baseUrl)) {
    return 32_000;
  }
  return DEFAULT_CONTEXT_WINDOW;
}

export function computeEffectiveInputBudget(
  profile: Pick<ModelProfile, 'modelId' | 'protocol' | 'capabilities'> & { baseUrl?: string },
): EffectiveInputBudget {
  const contextWindow = resolveModelContextWindow(profile);
  const maxOutputTokens = profile.capabilities?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const reservedOutput = Math.min(maxOutputTokens, Math.floor(contextWindow * 0.45));
  const safetyReserveTokens = Math.min(4_096, Math.max(1_024, Math.round(contextWindow * 0.04)));
  const effectiveInputBudget = Math.max(
    MIN_EFFECTIVE_INPUT_BUDGET,
    contextWindow - reservedOutput - safetyReserveTokens,
  );
  return {
    contextWindow,
    maxOutputTokens,
    safetyReserveTokens,
    effectiveInputBudget,
  };
}

export function calibrateTokenEstimate(
  estimatedTokens: number,
  calibration?: RealUsageCalibration,
): number {
  if (
    !calibration ||
    calibration.inputTokens <= 0 ||
    calibration.estimatedAtCapture <= 0 ||
    estimatedTokens <= 0
  ) {
    return Math.max(0, Math.round(estimatedTokens));
  }
  const rawRatio = calibration.inputTokens / calibration.estimatedAtCapture;
  const clampedRatio = Math.min(1.8, Math.max(0.6, rawRatio));
  return Math.max(1, Math.round(estimatedTokens * clampedRatio));
}
