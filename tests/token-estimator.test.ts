import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  calibrateTokenEstimate,
  computeEffectiveInputBudget,
  estimateImageTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateTextTokens,
  resolveModelContextWindow,
} from '../src/ai/tokenEstimator';
import type { ModelProfile } from '../src/types/schema';

function makeProfile(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'test-profile',
    profileName: 'Test Model',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.example.com/v1',
    modelId: 'gpt-4o',
    customHeaders: {},
    extraBody: {},
    builtIn: false,
    capabilities: {
      supportsNativeVideo: 'none',
      supportsMixedVideoAndImage: false,
      supportsMultiImage: true,
      maxImagesPerTurn: 10,
      supportsNativeAudio: false,
      supportsStructuredOutput: 'json_object',
      supportsToolCalling: true,
      maxPayloadMB: 20,
      ...(overrides.capabilities ?? {}),
    },
    ...overrides,
  };
}

describe('tokenEstimator (Phase B)', () => {
  it('estimates empty, ASCII English, CJK Chinese, and code text tokens sensibly', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens('   ')).toBe(0);

    const ascii = 'Hello world! This is a standard English sentence with forty words.';
    const asciiTokens = estimateTextTokens(ascii);
    expect(asciiTokens).toBeGreaterThanOrEqual(12);
    expect(asciiTokens).toBeLessThanOrEqual(30);

    const cjk = '点击立即支付按钮后接口返回五百错误并且界面没有任何提示';
    const cjkTokens = estimateTextTokens(cjk);
    // CJK characters weigh significantly more per character than ASCII
    expect(cjkTokens).toBeGreaterThan(cjk.length);
    expect(cjkTokens).toBeLessThanOrEqual(cjk.length * 2);

    const code = '{"blockType":"issue_card","payload":{"severity":"blocker","title":"500"}}';
    expect(estimateTextTokens(code)).toBeGreaterThan(15);
  });

  it('estimates VLM image tokens according to protocol and dimensions or base64 size', () => {
    expect(estimateImageTokens({ mimeType: 'image/webp', width: 1280, height: 720 }, 'google_gemini')).toBe(258);
    expect(estimateImageTokens({ mimeType: 'image/webp', width: 2560, height: 1440 }, 'google_gemini')).toBe(516);

    const openaiSmall = estimateImageTokens({ mimeType: 'image/webp', width: 512, height: 512 }, 'openai_native');
    const openaiLarge = estimateImageTokens({ mimeType: 'image/webp', width: 1280, height: 720 }, 'openai_native');
    expect(openaiSmall).toBe(85 + 170);
    expect(openaiLarge).toBeGreaterThan(openaiSmall);

    const tinyBase64 = 'A'.repeat(10_000);
    const hugeBase64 = 'A'.repeat(300_000);
    expect(estimateImageTokens({ mimeType: 'image/webp', data: tinyBase64 }, 'openai_compatible')).toBeLessThan(
      estimateImageTokens({ mimeType: 'image/webp', data: hugeBase64 }, 'openai_compatible'),
    );
  });

  it('resolves model context windows from explicit capability or protocol/modelId heuristics', () => {
    expect(
      resolveModelContextWindow(
        makeProfile({ capabilities: { ...makeProfile().capabilities, contextWindow: 200_000 } }),
      ),
    ).toBe(200_000);
    expect(resolveModelContextWindow(makeProfile({ protocol: 'google_gemini', modelId: 'gemini-2.5-flash' }))).toBe(
      1_000_000,
    );
    expect(resolveModelContextWindow(makeProfile({ protocol: 'xai_grok', modelId: 'grok-4' }))).toBe(256_000);
    expect(resolveModelContextWindow(makeProfile({ modelId: 'deepseek-chat' }))).toBe(64_000);
    expect(resolveModelContextWindow(makeProfile({ baseUrl: 'http://localhost:11434/v1', modelId: 'qwen2.5vl' }))).toBe(
      32_000,
    );
    expect(resolveModelContextWindow(makeProfile({ modelId: 'custom-model' }))).toBe(128_000);
  });

  it('computes effective input budget reserving output tokens and safety buffer', () => {
    const budget = computeEffectiveInputBudget(
      makeProfile({
        capabilities: {
          ...makeProfile().capabilities,
          contextWindow: 128_000,
          maxOutputTokens: 16_384,
        },
      }),
    );
    expect(budget.contextWindow).toBe(128_000);
    expect(budget.maxOutputTokens).toBe(16_384);
    expect(budget.effectiveInputBudget).toBeLessThan(128_000 - 16_384);
    expect(budget.effectiveInputBudget).toBeGreaterThan(100_000);

    // Even a tiny 8k context window with huge maxOutputTokens retains a safe floor
    const smallBudget = computeEffectiveInputBudget(
      makeProfile({
        capabilities: {
          ...makeProfile().capabilities,
          contextWindow: 8_192,
          maxOutputTokens: 16_384,
        },
      }),
    );
    expect(smallBudget.effectiveInputBudget).toBeGreaterThanOrEqual(4_096);
  });

  it('measures mixed multimodal transcripts including tool calls and tool results', () => {
    const messages: AgentMessage[] = [
      { role: 'system', content: '你是报告专家', timestamp: 1 },
      {
        role: 'user',
        content: [
          { type: 'text', text: '请帮我分析这段录屏' },
          { type: 'image', data: 'A'.repeat(60_000), mimeType: 'image/webp' },
        ],
        timestamp: 2,
      },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先查看关键步骤' },
          { type: 'toolCall', id: 'tc-1', name: 'init_report', arguments: { title: '报告', subtitle: '总结' } },
        ],
        api: 'walkthrough-openai_compatible',
        provider: 'walkthrough',
        model: 'gpt-4o',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'toolUse',
        timestamp: 3,
      },
      {
        role: 'toolResult',
        toolCallId: 'tc-1',
        toolName: 'init_report',
        content: [{ type: 'text', text: '{"heroBlockId":"hero-1"}' }],
        isError: false,
        timestamp: 4,
      },
    ];

    const single = estimateMessageTokens(messages[1]!, 'openai_compatible');
    expect(single).toBeGreaterThan(400);

    const stats = estimateMessagesTokens(messages, 'openai_compatible');
    expect(stats.imageCount).toBe(1);
    expect(stats.imageTokens).toBeGreaterThan(0);
    expect(stats.textTokens).toBeGreaterThan(0);
    expect(stats.totalTokens).toBe(stats.textTokens + stats.imageTokens);
    expect(stats.messageCount).toBe(4);
  });

  it('calibrates token estimate safely using real provider input usage within clamped ratio bounds', () => {
    // Real usage was 1.25x higher than heuristic
    expect(calibrateTokenEstimate(10_000, { inputTokens: 12_500, estimatedAtCapture: 10_000 })).toBe(12_500);
    // Extreme ratio gets clamped at 1.8x max and 0.6x min
    expect(calibrateTokenEstimate(10_000, { inputTokens: 50_000, estimatedAtCapture: 10_000 })).toBe(18_000);
    expect(calibrateTokenEstimate(10_000, { inputTokens: 1_000, estimatedAtCapture: 10_000 })).toBe(6_000);
    expect(calibrateTokenEstimate(10_000, undefined)).toBe(10_000);
  });
});
