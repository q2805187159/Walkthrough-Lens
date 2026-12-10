import { describe, expect, it } from 'vitest';
import {
  CapturedEventSchema,
  ChatMessageSchema,
  DEFAULT_MAX_OUTPUT_TOKENS,
  GeneratedDocumentSchema,
  ModelCapabilityProfileSchema,
  ModelProfileSchema,
  OutputTemplatePresetSchema,
  StructuredItemSchema,
  TranscriptSegmentSchema,
  WalkthroughSessionSchema,
} from '../src/types/schema';

const validUuid = '0190a5e6-0000-7000-8000-000000000001';

describe('WalkthroughSessionSchema', () => {
  const valid = {
    id: validUuid,
    mode: 'tab',
    outputTemplateId: 'builtin:walkthrough-review',
    pageContext: {
      url: 'https://example.com/app',
      viewport: { width: 1280, height: 720 },
    },
    startedAt: 1700000000000,
    status: 'recording',
  };

  it('接受最小合法会话并填默认值', () => {
    const r = WalkthroughSessionSchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.title).toBe('未命名会话');
      expect(r.data.userGoalPrompt).toBe('');
      expect(r.data.durationMs).toBe(0);
      expect(r.data.pageContext.title).toBe('');
      expect(r.data.pageContext.userAgent).toBe('');
      expect(r.data.pageContext.frameworkDetected).toBe('unknown');
    }
  });

  it('JSON round-trip 相等', () => {
    const r = WalkthroughSessionSchema.parse(valid);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it.each([
    ['mode 非法', { ...valid, mode: 'window' }],
    ['status 非法', { ...valid, status: 'stopped' }],
    ['frameworkDetected 非法', { ...valid, pageContext: { ...valid.pageContext, frameworkDetected: 'svelte' } }],
    ['缺 id', (({ id, ...rest }) => rest)(valid)],
    ['url 非 URL', { ...valid, pageContext: { ...valid.pageContext, url: 'not-a-url' } }],
  ])('拒绝：%s', (_, bad) => {
    expect(WalkthroughSessionSchema.safeParse(bad).success).toBe(false);
  });
});

describe('OutputTemplatePresetSchema', () => {
  const valid = {
    id: 'builtin:walkthrough-review',
    name: '录屏走查',
    systemPrompt: '你是一名资深前端走查工程师……',
    expectedView: 'checklist',
    builtIn: true,
  };

  it('接受合法模板', () => {
    const r = OutputTemplatePresetSchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.description).toBe('');
  });

  it.each([
    ['expectedView 非法', { ...valid, expectedView: 'canvas' }],
    ['name 超长', { ...valid, name: 'x'.repeat(81) }],
    ['systemPrompt 空', { ...valid, systemPrompt: '' }],
    ['缺 builtIn', (({ builtIn, ...rest }) => rest)(valid)],
  ])('拒绝：%s', (_, bad) => {
    expect(OutputTemplatePresetSchema.safeParse(bad).success).toBe(false);
  });
});

describe('TranscriptSegmentSchema', () => {
  const valid = {
    id: validUuid,
    sessionId: validUuid,
    startMs: 1200,
    endMs: 3400,
    text: '这个按钮点了没反应',
    provider: 'webgpu-whisper',
  };

  it('接受合法片段；words 可选', () => {
    expect(TranscriptSegmentSchema.safeParse(valid).success).toBe(true);
    const withWords = {
      ...valid,
      words: [{ word: '按钮', startMs: 1200, endMs: 1500 }],
    };
    expect(TranscriptSegmentSchema.safeParse(withWords).success).toBe(true);
  });

  it.each([
    ['text 空', { ...valid, text: '' }],
    ['provider 空', { ...valid, provider: '' }],
    ['缺 sessionId', (({ sessionId, ...rest }) => rest)(valid)],
  ])('拒绝：%s', (_, bad) => {
    expect(TranscriptSegmentSchema.safeParse(bad).success).toBe(false);
  });
});

describe('CapturedEventSchema', () => {
  const valid = {
    id: validUuid,
    sessionId: validUuid,
    timestampMs: 12345,
    kind: 'click',
  };

  it('接受最小事件；target/coords/sourceHint/errorDetail/screenshotId 全可选', () => {
    expect(CapturedEventSchema.safeParse(valid).success).toBe(true);
  });

  it('接受带 sourceHint 的完整事件', () => {
    const full = {
      ...valid,
      kind: 'console_error',
      errorDetail: { message: 'TypeError: x is undefined', stack: 'at foo (app.js:1:2)' },
      sourceHint: {
        framework: 'react19',
        componentStack: ['CheckoutFooter'],
        filePath: 'src/components/CheckoutFooter.tsx',
        line: 84,
        resolutionMethod: 'debugStack_sourcemap',
      },
    };
    expect(CapturedEventSchema.safeParse(full).success).toBe(true);
  });

  it.each([
    ['kind 非法', { ...valid, kind: 'scroll' }],
    ['resolutionMethod 非法', { ...valid, sourceHint: { framework: 'react19', componentStack: [], resolutionMethod: 'magic' } }],
    ['boundingBox 缺字段', { ...valid, target: { tag: 'button', boundingBox: { x: 1, y: 2 } } }],
    ['httpStatus 非数值', { ...valid, kind: 'network_error', errorDetail: { message: 'x', httpStatus: '500' } }],
  ])('拒绝：%s', (_, bad) => {
    expect(CapturedEventSchema.safeParse(bad).success).toBe(false);
  });
});

describe('StructuredItemSchema', () => {
  const valid = {
    id: validUuid,
    sessionId: validUuid,
    index: 1,
    kind: 'bug',
    title: '提交订单按钮无响应',
    confidence: 0.6,
  };

  it('接受最小 item 并填默认（steps/screenshotIds/reviewStatus）', () => {
    const r = StructuredItemSchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.steps).toEqual([]);
      expect(r.data.screenshotIds).toEqual([]);
      expect(r.data.reviewStatus).toBe('pending');
      expect(r.data.summary).toBe('');
    }
  });

  it.each([
    ['index 为 0', { ...valid, index: 0 }],
    ['index 负数', { ...valid, index: -1 }],
    ['confidence 超 1', { ...valid, confidence: 1.5 }],
    ['confidence 负数', { ...valid, confidence: -0.1 }],
    ['reviewStatus 非法', { ...valid, reviewStatus: 'done' }],
    ['kind 空', { ...valid, kind: '' }],
    ['screenshotIds 超 8', { ...valid, screenshotIds: Array.from({ length: 9 }, (_, i) => `${i}`) }],
    ['title 超长', { ...valid, title: 'x'.repeat(201) }],
  ])('拒绝：%s', (_, bad) => {
    expect(StructuredItemSchema.safeParse(bad).success).toBe(false);
  });
});

describe('GeneratedDocumentSchema', () => {
  const valid = {
    id: validUuid,
    sessionId: validUuid,
    title: '下单流程 SOP',
    markdown: '# 下单流程\n1. 打开购物车',
    updatedAt: 1700000000000,
  };

  it('接受最小文档并填默认', () => {
    const r = GeneratedDocumentSchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.currentVersion).toBe(1);
      expect(r.data.versions).toEqual([]);
    }
  });

  it('接受多版本快照', () => {
    const withVersions = {
      ...valid,
      currentVersion: 2,
      versions: [
        { version: 1, markdown: '# v1', createdAt: 1700000000000 },
        { version: 2, markdown: '# v2', createdAt: 1700000001000, summary: '修订' },
      ],
    };
    expect(GeneratedDocumentSchema.safeParse(withVersions).success).toBe(true);
  });

  it.each([
    ['title 空', { ...valid, title: '' }],
    ['markdown 缺失', (({ markdown, ...rest }) => rest)(valid)],
  ])('拒绝：%s', (_, bad) => {
    expect(GeneratedDocumentSchema.safeParse(bad).success).toBe(false);
  });
});

describe('ChatMessageSchema', () => {
  const valid = {
    id: validUuid,
    sessionId: validUuid,
    role: 'user',
    content: '把第2条和第4条合并',
    createdAt: 1700000000000,
  };

  it('接受合法消息；modelProfileId 可选（内置 slug 或 UUID 均可）', () => {
    expect(ChatMessageSchema.safeParse(valid).success).toBe(true);
    expect(
      ChatMessageSchema.safeParse({ ...valid, modelProfileId: validUuid }).success,
    ).toBe(true);
    // I7 修复：内置 profile 的 id 是 slug（如 builtin:glm-4.6v），必须可作溯源外键。
    expect(
      ChatMessageSchema.safeParse({ ...valid, modelProfileId: 'builtin:glm-4.6v' })
        .success,
    ).toBe(true);
  });

  it('拒绝 role 非法', () => {
    expect(ChatMessageSchema.safeParse({ ...valid, role: 'tool' }).success).toBe(false);
  });
});

describe('ModelCapabilityProfileSchema', () => {
  it('空对象全部填默认', () => {
    const r = ModelCapabilityProfileSchema.safeParse({});
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.supportsNativeVideo).toBe('none');
      expect(r.data.supportsMixedVideoAndImage).toBe(false);
      expect(r.data.maxImagesPerTurn).toBe(0);
      expect(r.data.supportsStructuredOutput).toBe('prompt_fallback');
      expect(r.data.maxPayloadMB).toBe(20);
    }
  });

  it.each([
    ['supportsNativeVideo 旧枚举', { supportsNativeVideo: 'openai_video_url' }],
    ['supportsNativeVideo 非法', { supportsNativeVideo: 'ftp' }],
    ['maxImagesPerTurn 负数', { maxImagesPerTurn: -1 }],
    ['maxPayloadMB 非正', { maxPayloadMB: 0 }],
    ['supportsStructuredOutput 非法', { supportsStructuredOutput: 'yaml' }],
  ])('拒绝：%s', (_, bad) => {
    expect(ModelCapabilityProfileSchema.safeParse(bad).success).toBe(false);
  });
});

describe('ModelProfileSchema', () => {
  const valid = {
    id: validUuid,
    profileName: '智谱 GLM-4.6V',
    protocol: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelId: 'glm-4.6v',
  };

  it('接受最小 profile 并填默认', () => {
    const r = ModelProfileSchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.customHeaders).toEqual({});
      expect(r.data.extraBody).toEqual({});
      expect(r.data.builtIn).toBe(false);
      expect(r.data.capabilities.supportsNativeVideo).toBe('none');
    }
  });

  it.each([
    ['profileName 空', { ...valid, profileName: '' }],
    ['profileName 超长', { ...valid, profileName: 'x'.repeat(81) }],
    ['protocol 非法', { ...valid, protocol: 'anthropic' }],
    ['baseUrl 非 URL', { ...valid, baseUrl: 'open.bigmodel.cn' }],
    ['modelId 空', { ...valid, modelId: '' }],
    ['id 空', { ...valid, id: '' }],
    ['id 纯空白', { ...valid, id: '   ' }],
  ])('拒绝：%s', (_, bad) => {
    expect(ModelProfileSchema.safeParse(bad).success).toBe(false);
  });

  it('maxOutputTokens 为可选有界整数，旧配置缺省可读且不报错', () => {
    const legacy = ModelProfileSchema.parse(valid);
    expect(legacy.capabilities.maxOutputTokens).toBeUndefined();
    expect(DEFAULT_MAX_OUTPUT_TOKENS).toBe(16_384);
    expect(ModelProfileSchema.parse({ ...valid, capabilities: { maxOutputTokens: 32_768 } }).capabilities.maxOutputTokens).toBe(32_768);
    expect(ModelProfileSchema.parse({ ...valid, capabilities: { maxOutputTokens: 131_072 } }).capabilities.maxOutputTokens).toBe(131_072);
    for (const maxOutputTokens of [1023, 131_073, 1500.5, Number.NaN]) {
      expect(ModelProfileSchema.safeParse({ ...valid, capabilities: { maxOutputTokens } }).success).toBe(false);
    }
  });
});
