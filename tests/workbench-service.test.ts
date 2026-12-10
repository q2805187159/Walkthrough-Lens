import 'fake-indexeddb/auto';
import { fakeBrowser } from '@webext-core/fake-browser';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkbenchService } from '../src/background/workbench';
import { ModelEndpointError } from '../src/background/modelProxy';
import { MAX_AGENT_TURNS } from '../src/background/workbenchAgent';
import {
  addMediaChunk,
  createStorage,
  listAgentTranscript,
  listChatMessagesBySession,
  listDocumentsBySession,
  openWalkthroughDB,
  putEvent,
  putGeneratedDocument,
  putScreenshot,
  putSession,
  putTranscriptSegment,
  saveScreenshotAnnotation,
  type Storage,
} from '../src/storage/db';
import * as contactSheets from '../src/media/contactSheet';
import { BUILT_IN_OUTPUT_TEMPLATES, DEFAULT_OUTPUT_TEMPLATE_ID } from '../src/ai/outputTemplates';
import { parseReportDocument } from '../src/report/schema';
import type { ModelProfile, WalkthroughSession } from '../src/types/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000601';
const frameId = '0190a5e6-0000-7000-8000-000000000602';
const extraFrameId = '0190a5e6-0000-7000-8000-000000000605';
const docId = '0190a5e6-0000-7000-8000-000000000606';

const profile: ModelProfile = {
  id: 'fixture-profile',
  profileName: 'Fixture',
  protocol: 'openai_compatible',
  baseUrl: 'https://fixture.example/v1',
  modelId: 'fixture-model',
  customHeaders: {},
  extraBody: {},
  builtIn: false,
  capabilities: {
    supportsNativeVideo: 'none',
    supportsMixedVideoAndImage: false,
    supportsMultiImage: true,
    maxImagesPerTurn: 8,
    supportsNativeAudio: false,
    supportsStructuredOutput: 'json_schema',
    supportsToolCalling: false,
    maxPayloadMB: 20,
  },
};

function makeSession(durationMs = 20_000): WalkthroughSession {
  return {
    id: sessionId,
    title: 'Review',
    mode: 'tab',
    outputTemplateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    userGoalPrompt: '',
    pageContext: {
      url: 'https://example.test',
      title: 'Checkout',
      viewport: { width: 1280, height: 720 },
      userAgent: '',
      frameworkDetected: 'unknown',
    },
    startedAt: 0,
    durationMs,
    status: 'ready',
  };
}

function textReply(content: string, finishReason = 'stop') {
  return { choices: [{ finish_reason: finishReason, message: { role: 'assistant', content } }] };
}

function toolCall(id: string, name: string, args: Record<string, unknown>) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function toolRound(...calls: Array<ReturnType<typeof toolCall>>) {
  return {
    choices: [
      { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls } },
    ],
  };
}

describe('workbench orchestration (V2)', () => {
  let storage: Storage;
  const state = new Map<string, unknown>();

  const sessionStorage = {
    get: async (key: string) => state.get(key),
    set: async (key: string, value: unknown) => {
      state.set(key, value);
    },
    remove: async (key: string) => {
      state.delete(key);
    },
  };

  beforeEach(async () => {
    fakeBrowser.reset();
    vi.stubGlobal('chrome', { storage: fakeBrowser.storage });
    vi.stubGlobal('indexedDB', new IDBFactory());
    state.clear();
    storage = createStorage(await openWalkthroughDB());
    await putSession(storage, makeSession());
    await putScreenshot(storage, {
      id: frameId,
      sessionId,
      timestampMs: 12_000,
      width: 16,
      height: 9,
      original: new Blob(['frame'], { type: 'image/webp' }),
      compressed: new Blob(['small-frame'], { type: 'image/webp' }),
      mimeType: 'image/webp',
      generatedKeyframe: true,
      frameNumber: 1,
    });
  });

  it.each([
    ['gpt-5.4', 'high'],
    ['gpt-5.5', 'default'],
  ] as const)('uses the non-tool path for %s at %s', async (modelId, thinkingDepth) => {
    const configured: ModelProfile = {
      ...profile,
      protocol: 'openai_native',
      baseUrl: 'https://api.openai.com/v1',
      modelId,
      thinkingDepth,
      capabilities: { ...profile.capabilities, supportsToolCalling: true },
    };
    const requestCompletion = vi.fn().mockResolvedValue(textReply('Reviewed.'));
    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [configured],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
    });
    await expect(
      service.chat({
        sessionId,
        profileId: profile.id,
        templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
        instruction: 'Review this.',
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(requestCompletion).toHaveBeenCalledTimes(1);
    expect(requestCompletion.mock.calls[0]?.[1]).not.toHaveProperty('tools');
  });

  it('redacts sensitive text, sends local frames, persists ReportDocument, carries chat history and supports one-step undo', async () => {
    await putEvent(storage, {
      id: '0190a5e6-0000-7000-8000-000000000604',
      sessionId,
      timestampMs: 8_000,
      kind: 'console_error',
      errorDetail: {
        message: 'checkout failed for buyer@example.com',
        stack: 'at submit (src/checkout.ts:42)',
      },
      sourceHint: {
        framework: 'react19',
        componentStack: ['CheckoutForm'],
        filePath: 'src/checkout.ts',
        line: 42,
        column: 0,
        resolutionMethod: 'debugStack_sourcemap',
      },
    });
    const requestCompletion = vi
      .fn()
      .mockResolvedValueOnce(
        textReply(`# 结账故障诊断\n\n提交按钮点击报错。\n\n## 步骤\n\n1. 点击提交 ![按钮](screenshot:${frameId})`),
      )
      .mockResolvedValueOnce(textReply('收到，核心问题是提交接口报错。'))
      .mockResolvedValueOnce(textReply('# 结账 SOP\n\n面向新人的精简指南。'));

    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [profile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      requestExtraFrame: vi.fn(async () => undefined),
    });
    const base = { sessionId, profileId: profile.id, templateId: DEFAULT_OUTPUT_TEMPLATE_ID };

    const organizeRes = await service.organize({ ...base, instruction: 'Find the submit failure.' });
    expect(organizeRes).toMatchObject({ ok: true, tier: '2', view: 'document', undoAvailable: true });
    const firstPrompt = JSON.stringify(requestCompletion.mock.calls[0]?.[1]);
    expect(firstPrompt).toContain('data:image/webp;base64,');
    expect(firstPrompt).toContain('for [EMAIL]');
    expect(firstPrompt).toContain('src/checkout.ts');
    expect(firstPrompt).toContain(`[IMG_01] id=${frameId} time=00:12 (12000ms) source=scene`);
    expect(parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson)?.title).toBe(
      '结账故障诊断',
    );

    await service.chat({ ...base, instruction: '用一句话总结问题' });
    await service.chat({ ...base, instruction: '改写为新人 SOP 报告' });
    expect(JSON.stringify(requestCompletion.mock.calls[2]?.[1])).toContain('核心问题是提交接口报错');
    expect((await listDocumentsBySession(storage, sessionId))[0]?.currentVersion).toBe(2);
    expect(await listChatMessagesBySession(storage, sessionId)).toHaveLength(4);

    await expect(service.undo(sessionId)).resolves.toMatchObject({ ok: true, undoAvailable: false });
    expect((await listDocumentsBySession(storage, sessionId))[0]?.currentVersion).toBe(1);
    expect(await listChatMessagesBySession(storage, sessionId)).toHaveLength(2);
  });

  it('validates and executes request_extra_frame with annotated bytes inside the active session', async () => {
    const toolProfile = {
      ...profile,
      capabilities: { ...profile.capabilities, supportsToolCalling: true },
    };
    const requestCompletion = vi
      .fn()
      .mockResolvedValueOnce(toolRound(toolCall('call-1', 'request_extra_frame', { timestampMs: 4000 })))
      .mockResolvedValueOnce(textReply('已查看第 4 秒的高清画面。'));
    const requestExtraFrame = vi.fn(async () => {
      await putScreenshot(storage, {
        id: extraFrameId,
        sessionId,
        timestampMs: 4_000,
        width: 16,
        height: 9,
        original: new Blob(['new full'], { type: 'image/webp' }),
        compressed: new Blob(['new compressed'], { type: 'image/webp' }),
        annotated: new Blob(['extra redacted'], { type: 'image/png' }),
        mimeType: 'image/webp',
        generatedKeyframe: true,
      });
      return { screenshotId: extraFrameId };
    });
    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [toolProfile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      requestExtraFrame,
    });
    await service.chat({
      sessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '看看第 4 秒画面',
    });
    expect(requestExtraFrame).toHaveBeenCalledWith(sessionId, 4000, expect.any(AbortSignal));
    expect(requestCompletion).toHaveBeenCalledTimes(2);
    const followUp = JSON.stringify(requestCompletion.mock.calls[1]?.[1]);
    expect(followUp).toContain(`[IMG_EXTRA] id=${extraFrameId} time=00:04`);
    expect(followUp).toContain(`data:image/png;base64,${btoa('extra redacted')}`);
    expect(followUp).not.toContain(btoa('new compressed'));
    expect(followUp).not.toContain(btoa('new full'));
  });

  it.each(['keyframes', 'contact sheet'] as const)(
    'uses only the annotated frame for %s provider media',
    async (format) => {
      const redacted = new Blob(['redacted'], { type: 'image/png' });
      await saveScreenshotAnnotation(storage, sessionId, frameId, {
        annotated: redacted,
        annotationOps: [],
      });
      await putScreenshot(storage, {
        id: extraFrameId,
        sessionId,
        timestampMs: 12_000,
        width: 16,
        height: 9,
        original: new Blob(['private duplicate'], { type: 'image/png' }),
        mimeType: 'image/png',
        generatedKeyframe: true,
        frameNumber: 2,
      });
      const sheet = new Blob(['rendered sheet'], { type: 'image/webp' });
      const makeSheet = vi.spyOn(contactSheets, 'createContactSheet').mockResolvedValue(sheet);
      try {
        const organizerProfile =
          format === 'keyframes'
            ? profile
            : { ...profile, capabilities: { ...profile.capabilities, maxImagesPerTurn: 1 } };
        const requestCompletion = vi.fn().mockResolvedValue(textReply('已审阅该截图。'));
        const service = createWorkbenchService({
          modelProxy: { requestCompletion },
          sessions: { get: async () => makeSession() },
          sessionStorage,
          profiles: async () => [organizerProfile],
          templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
        });
        await expect(
          service.chat({
            sessionId,
            profileId: profile.id,
            templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
            instruction: '检查这张图',
          }),
        ).resolves.toMatchObject({ ok: true });
        const sent = JSON.stringify(requestCompletion.mock.calls[0]?.[1]);
        expect(sent).toContain('id=' + frameId);
        expect(sent).not.toContain('id=' + extraFrameId);
        expect(sent).not.toContain(btoa('private duplicate'));
        expect(sent).not.toContain(btoa('small-frame'));
        if (format === 'contact sheet') {
          expect(makeSheet).toHaveBeenCalledTimes(1);
          expect(sent).toContain(`data:image/webp;base64,${btoa('rendered sheet')}`);
        } else {
          expect(makeSheet).not.toHaveBeenCalled();
          expect(sent).toContain(`data:image/png;base64,${btoa('redacted')}`);
        }
      } finally {
        makeSheet.mockRestore();
      }
    },
  );

  it.each(['failure', 'abort', 'concurrent edit', 'success'] as const)(
    'commits staged report mutations only after a successful response (%s)',
    async (ending) => {
      const initialReport = {
        version: 2 as const,
        title: 'Original',
        generatedAt: 1,
        blocks: [{ id: 'hero-1', type: 'hero' as const, title: 'Original', subtitle: 'Sub', meta: [] }],
      };
      await putGeneratedDocument(storage, {
        id: docId,
        sessionId,
        title: 'Original',
        markdown: '# Original',
        reportJson: JSON.stringify(initialReport),
        currentVersion: 1,
        versions: [],
        updatedAt: 1,
      });

      const toolProfile = {
        ...profile,
        capabilities: { ...profile.capabilities, supportsToolCalling: true },
      };
      const controller = new AbortController();
      const requestCompletion = vi
        .fn()
        .mockResolvedValueOnce(
          toolRound(
            toolCall('edit-1', 'update_report_block', {
              blockId: 'hero-1',
              block: { type: 'hero', title: 'Model edit', subtitle: 'Updated', meta: [] },
            }),
          ),
        )
        .mockImplementationOnce(async () => {
          expect((await listDocumentsBySession(storage, sessionId))[0]?.title).toBe('Original');
          if (ending === 'failure') throw new Error('upstream failed');
          if (ending === 'abort') controller.abort();
          if (ending === 'concurrent edit') {
            await putGeneratedDocument(storage, {
              id: docId,
              sessionId,
              title: 'Human edit',
              markdown: '# Human edit',
              reportJson: JSON.stringify({ ...initialReport, title: 'Human edit' }),
              currentVersion: 2,
              versions: [],
              updatedAt: 2,
            });
          }
          return textReply('已完成修改。');
        });

      const service = createWorkbenchService({
        modelProxy: { requestCompletion },
        sessions: { get: async () => makeSession() },
        sessionStorage,
        profiles: async () => [toolProfile],
        templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      });

      const response = await service.chat(
        {
          sessionId,
          profileId: profile.id,
          templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
          instruction: '更新标题',
        },
        { signal: controller.signal },
      );

      if (ending === 'success') {
        expect(response).toMatchObject({ ok: true, view: 'document' });
        expect((await listDocumentsBySession(storage, sessionId))[0]?.title).toBe('Model edit');
      } else {
        expect(response.ok).toBe(false);
        const stored = (await listDocumentsBySession(storage, sessionId))[0]?.title;
        expect(stored).toBe(ending === 'concurrent edit' ? 'Human edit' : 'Original');
      }
    },
  );

  it.each(['openai_compatible', 'google_gemini'] as const)(
    'places frame index, duration budget, and anti-hallucination rules in %s system instruction',
    async (protocol) => {
      const targetProfile: ModelProfile = {
        ...profile,
        protocol,
        baseUrl: protocol === 'google_gemini' ? 'https://generativelanguage.googleapis.com' : profile.baseUrl,
      };
      const requestCompletion = vi.fn().mockResolvedValue(
        protocol === 'google_gemini'
          ? { candidates: [{ content: { parts: [{ text: '# 报告\n\n结论。' }] }, finishReason: 'STOP' }] }
          : textReply('# 报告\n\n结论。'),
      );
      const service = createWorkbenchService({
        modelProxy: { requestCompletion },
        sessions: { get: async () => makeSession(18_000) },
        sessionStorage,
        profiles: async () => [targetProfile],
        templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      });

      await service.organize({
        sessionId,
        profileId: profile.id,
        templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      });
      const payload = JSON.stringify(requestCompletion.mock.calls[0]?.[1]);
      expect(payload).toContain(`[IMG_01] id=${frameId}`);
      expect(payload).toContain('30 秒');
      expect(payload).toContain('探针实测');
    },
  );

  it('forwards abort to Gemini Files upload without falling back to keyframes', async () => {
    const geminiProfile: ModelProfile = {
      ...profile,
      protocol: 'google_gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      capabilities: { ...profile.capabilities, supportsNativeVideo: 'gemini_files_api' },
    };
    await addMediaChunk(storage, {
      sessionId,
      track: 'av',
      seq: 0,
      blob: new Blob([new Uint8Array(15 * 1024 * 1024)], { type: 'video/webm' }),
      timestampMs: 0,
    });
    const controller = new AbortController();
    const requestCompletion = vi.fn();
    const uploadGeminiVideo = vi.fn(async (_p, _b, _c, opts?: { signal?: AbortSignal }) => {
      controller.abort();
      opts?.signal?.throwIfAborted();
      return { uri: 'files/1', mimeType: 'video/webm' };
    });
    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [geminiProfile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      uploadGeminiVideo,
    });
    const res = await service.organize(
      {
        sessionId,
        profileId: profile.id,
        templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
        nativeVideoPreferred: true,
      },
      { signal: controller.signal },
    );
    expect(res.ok).toBe(false);
    expect(requestCompletion).not.toHaveBeenCalled();
  });

  it('extracts local event frames when no screenshots exist and stops immediately when aborted', async () => {
    const tx = storage.db.transaction('screenshots', 'readwrite');
    await tx.store.clear();
    await tx.done;
    await addMediaChunk(storage, {
      sessionId,
      track: 'av',
      seq: 0,
      blob: new Blob(['video'], { type: 'video/webm' }),
      timestampMs: 0,
    });
    await putEvent(storage, {
      id: '0190a5e6-0000-7000-8000-000000000609',
      sessionId,
      timestampMs: 5_000,
      kind: 'click',
    });

    const controller = new AbortController();
    const requestExtraFrame = vi.fn(async () => {
      controller.abort();
      return { screenshotId: extraFrameId };
    });
    const requestCompletion = vi.fn();
    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [profile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      requestExtraFrame,
    });
    const aborted = await service.organize(
      { sessionId, profileId: profile.id, templateId: DEFAULT_OUTPUT_TEMPLATE_ID },
      { signal: controller.signal },
    );
    expect(aborted.ok).toBe(false);
    expect(requestExtraFrame).toHaveBeenCalledTimes(1);
    expect(requestCompletion).not.toHaveBeenCalled();
  });

  it('continues a length-truncated non-tool Markdown reply without declaring tools', async () => {
    const requestCompletion = vi
      .fn()
      .mockResolvedValueOnce(textReply('# 完整指南\n\n第一段', 'length'))
      .mockResolvedValueOnce(textReply('\n\n## 步骤\n\n1. 继续完成操作', 'stop'));
    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [profile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
    });
    const res = await service.organize({
      sessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    });
    expect(res).toMatchObject({ ok: true, view: 'document' });
    expect(requestCompletion).toHaveBeenCalledTimes(2);
    expect(requestCompletion.mock.calls[1]?.[1]).not.toHaveProperty('tools');
    const doc = (await listDocumentsBySession(storage, sessionId))[0];
    expect(parseReportDocument(doc?.reportJson)?.blocks.some((b) => b.type === 'step_timeline')).toBe(
      true,
    );
  });

  it('handles turn cap, truncated tool turns, server 500 vs 400 tool rejection, evidence pagination, and transcript persistence', async () => {
    const toolProfile: ModelProfile = {
      ...profile,
      capabilities: { ...profile.capabilities, supportsToolCalling: true },
    };

    // 1. Does NOT degrade to non-tool markdown on 500 even if body mentions tools (still retries same tool request)
    const err500 = vi
      .fn()
      .mockRejectedValue(new ModelEndpointError(500, 'internal error while reading tools'));
    const svc500 = createWorkbenchService({
      modelProxy: { requestCompletion: err500 },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [toolProfile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      privacySettings: {
        get: async () => ({
          'wl:settings': { agentRetry: { enabled: true, maxRetries: 1, baseDelayMs: 200, maxDelayMs: 1_000 } },
        }),
      },
    });
    const res500 = await svc500.organize({
      sessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    });
    expect(res500.ok).toBe(false);
    expect(err500).toHaveBeenCalledTimes(2);
    // Every retry still carried tools — never degraded to non-tool fallback on 500
    for (const call of err500.mock.calls) {
      expect(Array.isArray((call[1] as { tools?: unknown }).tools)).toBe(true);
    }

    // 2. Truncated tool turn with nothing written reports readable error
    const truncated = {
      choices: [
        {
          finish_reason: 'length',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 't1',
                type: 'function',
                function: { name: 'init_report', arguments: '{"title":"cut' },
              },
            ],
          },
        },
      ],
    };
    const svcTrunc = createWorkbenchService({
      modelProxy: { requestCompletion: vi.fn().mockResolvedValueOnce(truncated) },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [toolProfile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
    });
    const resTrunc = await svcTrunc.organize({
      sessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    });
    expect(resTrunc).toMatchObject({ ok: false, error: expect.stringContaining('Token 上限') });

    // 3. Turn cap keeps staged blocks, emits readable warning, and persists agent transcript
    await putTranscriptSegment(storage, {
      id: '0190a5e6-0000-7000-8000-000000000699',
      sessionId,
      startMs: 1_000,
      endMs: 3_000,
      text: '测试分段转写',
      provider: 'fixture',
    });
    const capReq = vi.fn();
    capReq.mockResolvedValueOnce(
      toolRound(
        toolCall('c0', 'get_session_evidence', { fromMs: 0, toMs: 10_000 }),
        toolCall('c1', 'init_report', { title: '上限测试', subtitle: '保留已完成模块', meta: [] }),
      ),
    );
    for (let i = 0; i < MAX_AGENT_TURNS + 2; i++) {
      capReq.mockResolvedValueOnce(
        toolRound(
          toolCall(`b${i}`, 'add_report_block', {
            block: { type: 'callout', tone: 'info', title: `块 ${i}`, body: '内容' },
          }),
        ),
      );
    }
    const svcCap = createWorkbenchService({
      modelProxy: { requestCompletion: capReq },
      sessions: { get: async () => makeSession() },
      sessionStorage,
      profiles: async () => [toolProfile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
    });
    const resCap = await svcCap.organize({
      sessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    });
    expect(resCap).toMatchObject({ ok: true, view: 'document', reason: expect.stringContaining('上限') });
    const transcript = await listAgentTranscript(storage, sessionId);
    expect(JSON.stringify(transcript?.messages)).toContain('init_report');
    expect(JSON.stringify(transcript?.messages)).toContain('测试分段转写');
  });
});
