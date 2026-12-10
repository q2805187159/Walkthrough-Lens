import { describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, Message, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import 'fake-indexeddb/auto';
import { fakeBrowser } from '@webext-core/fake-browser';
import { IDBFactory } from 'fake-indexeddb';
import * as contactSheets from '../src/media/contactSheet';
import { toAgentTools } from '../src/ai/agentTools';
import {
  CACHE_FRIENDLY_L1_RATIO,
  pruneCompletedTurnHistory,
} from '../src/ai/contextCompactor';
import { BUILT_IN_OUTPUT_TEMPLATES, DEFAULT_OUTPUT_TEMPLATE_ID } from '../src/ai/outputTemplates';
import { buildStreamBody, type WalkthroughTranscript } from '../src/ai/piModelAdapter';
import { estimateTextTokens } from '../src/ai/tokenEstimator';
import {
  normalizeBlockPayload,
  stageWorkbenchTool,
  type WorkbenchToolRecords,
} from '../src/ai/workbenchTools';
import { createWorkbenchService } from '../src/background/workbench';
import { serializeAgentMessages } from '../src/background/workbenchAgent';
import {
  buildFrameAliasMap,
  buildFrameIndex,
  buildInterleavedNarrativeTimeline,
  buildWorkbenchSystemPrompt,
  type FrameReference,
  type WorkbenchImage,
} from '../src/background/workbenchEvidence';
import {
  createStorage,
  listFrameVisionCacheBySession,
  openWalkthroughDB,
  putEvent,
  putScreenshot,
  putSession,
} from '../src/storage/db';
import type { CapturedEvent, ModelProfile, WalkthroughSession } from '../src/types/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000701';
const frameA = '0190a5e6-0000-7000-8000-000000000702';
const frameB = '0190a5e6-0000-7000-8000-000000000703';

describe('Context Optimization Phase 1 — P0 base64 leak, Two-Zone static prefix, targeted get_current_report', () => {
  it('NEVER leaks raw image base64 into toolResult text or details for inspect_frame / request_extra_frame', async () => {
    const hugeBase64 = 'A'.repeat(120_000);
    const tools = toAgentTools(
      {
        sessionId,
        inspectFrame: vi.fn(async () => ({
          screenshotId: frameA,
          timestampMs: 4_000,
          cropped: true,
          image: { data: hugeBase64, mimeType: 'image/webp' },
          index: `[INSPECT_FRAME] id=${frameA} time=00:04 (局部放大)`,
        })),
        requestExtraFrame: vi.fn(async () => ({
          screenshotId: frameB,
          timestampMs: 9_000,
          image: { data: hugeBase64, mimeType: 'image/webp' },
          index: `[IMG_EXTRA] id=${frameB} time=00:09 (9000ms) source=scene`,
        })),
      },
      { items: [], documents: [] },
    );

    const inspectTool = tools.find((t) => t.name === 'inspect_frame')!;
    const inspectRes = await inspectTool.execute('call-1', { screenshotId: frameA }, undefined);
    const inspectText = inspectRes.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    const inspectImage = inspectRes.content.find((p) => p.type === 'image');

    expect(inspectImage).toEqual({ type: 'image', data: hugeBase64, mimeType: 'image/webp' });
    expect(inspectText).not.toContain('AAAAAAAAAA');
    expect(inspectText.length).toBeLessThan(400);
    expect(inspectText).toContain(frameA);
    expect(JSON.stringify(inspectRes.details)).not.toContain('AAAAAAAAAA');

    const extraTool = tools.find((t) => t.name === 'request_extra_frame')!;
    const extraRes = await extraTool.execute('call-2', { timestampMs: 9_000 }, undefined);
    const extraText = extraRes.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    const extraImage = extraRes.content.find((p) => p.type === 'image');

    expect(extraImage).toEqual({ type: 'image', data: hugeBase64, mimeType: 'image/webp' });
    expect(extraText).not.toContain('AAAAAAAAAA');
    expect(extraText.length).toBeLessThan(400);
    expect(extraText).toContain('[IMG_EXTRA]');
    expect(JSON.stringify(extraRes.details)).not.toContain('AAAAAAAAAA');
  });

  it('strips raw image base64 blobs before persisting agentTranscripts in serializeAgentMessages', () => {
    const hugeBase64 = 'B'.repeat(80_000);
    const messages: AgentMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '请分析首轮画面' },
          { type: 'image', data: hugeBase64, mimeType: 'image/webp' },
        ],
        timestamp: 1,
      },
      {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'inspect_frame',
        content: [
          { type: 'text', text: '{"screenshotId":"' + frameA + '"}' },
          { type: 'image', data: hugeBase64, mimeType: 'image/webp' },
        ],
        isError: false,
        timestamp: 2,
      },
    ];

    const record = serializeAgentMessages(sessionId, messages);
    const persistedJson = JSON.stringify(record.messages);
    expect(persistedJson).not.toContain('BBBBBBBBBB');
    expect(persistedJson).toContain('请分析首轮画面');
    expect(persistedJson).toContain(frameA);
  });

  it('keeps buildWorkbenchSystemPrompt 100% session-invariant for KV-cache prefix stability and cuts static token tax', () => {
    const skillPrompt = BUILT_IN_OUTPUT_TEMPLATES[0]!.systemPrompt;
    const refsA: FrameReference[] = [{ id: frameA, timestampMs: 3_000, source: 'click' }];
    const refsB: FrameReference[] = [
      { id: frameA, timestampMs: 3_000, source: 'click' },
      { id: frameB, timestampMs: 95_000, source: 'mark' },
    ];
    const imgsA: WorkbenchImage[] = [{ blob: new Blob(['a']), references: refsA }];
    const imgsB: WorkbenchImage[] = [{ blob: new Blob(['b']), references: refsB }];

    const sysShort = buildWorkbenchSystemPrompt(skillPrompt, imgsA, [], 15_000, true, refsA);
    const sysLong = buildWorkbenchSystemPrompt(skillPrompt, imgsB, imgsA, 240_000, true, refsB);

    // Byte-for-byte identical across sessions of completely different durations & frame sets!
    expect(sysShort).toBe(sysLong);
    expect(sysShort).not.toContain(frameA);
    expect(sysShort).not.toContain(frameB);

    const tools = toAgentTools({ sessionId }, { items: [], documents: [] });
    const toolsJson = JSON.stringify(
      tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
    );
    const totalStaticTokens = estimateTextTokens(sysShort) + estimateTextTokens(toolsJson);
    expect(totalStaticTokens).toBeLessThan(2_600);
  });

  it('supports targeted blockId and lightweight outline mode in get_current_report', async () => {
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    await stageWorkbenchTool({ sessionId }, records, {
      tool: 'init_report',
      args: { title: '结账走查诊断', subtitle: '提交订单返回 500。' },
    });
    await stageWorkbenchTool({ sessionId }, records, {
      tool: 'add_report_block',
      args: {
        block: {
          type: 'issue_card',
          severity: 'blocker',
          title: '支付提交 500',
          summary: '点击支付后服务端返回 500。' + '详细上下文'.repeat(80),
        },
      },
    });
    await stageWorkbenchTool({ sessionId }, records, {
      tool: 'add_report_block',
      args: {
        block: {
          type: 'narrative',
          heading: '背景说明',
          body: '完整背景描述。' + '段落文字'.repeat(80),
        },
      },
    });

    const outlineRes = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'get_current_report',
      args: { mode: 'outline' },
    });
    expect(outlineRes.data).toMatchObject({
      exists: true,
      title: '结账走查诊断',
      totalBlocks: 3,
      blocks: [
        { id: 'hero-1', type: 'hero', title: '结账走查诊断' },
        { id: 'issue_card-1', type: 'issue_card', title: '支付提交 500' },
        { id: 'narrative-1', type: 'narrative', title: '背景说明' },
      ],
    });
    expect(JSON.stringify(outlineRes.data).length).toBeLessThan(400);

    const singleRes = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'get_current_report',
      args: { blockId: 'issue_card-1' },
    });
    expect(singleRes.data).toMatchObject({
      exists: true,
      title: '结账走查诊断',
      totalBlocks: 3,
      block: { id: 'issue_card-1', type: 'issue_card', title: '支付提交 500' },
    });
    expect(JSON.stringify(singleRes.data)).not.toContain('完整背景描述');

    // Backward-compatible full mode when no args passed
    const fullRes = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'get_current_report',
      args: {},
    });
    expect(fullRes.data).toMatchObject({ exists: true, report: { title: '结账走查诊断' } });
  });
});

describe('Context Optimization Phase 2 — Evidence slimming, F01 aliases, Coarse-to-Fine visual funnel & frameVisionCache', () => {
  it('coalesces consecutive inputs on same target, collapses rapid duplicate clicks, merges short transcripts, and avoids duplicating errors', () => {
    const events: CapturedEvent[] = [
      {
        id: '0190a5e6-0000-7000-8000-000000000711',
        sessionId,
        timestampMs: 1_000,
        kind: 'input',
        value: 'a',
        target: { tag: 'input', textSnippet: '邮箱', playwrightLocator: 'getByLabel("邮箱")' },
      },
      {
        id: '0190a5e6-0000-7000-8000-000000000712',
        sessionId,
        timestampMs: 1_800,
        kind: 'input',
        value: 'abc@test',
        target: { tag: 'input', textSnippet: '邮箱', playwrightLocator: 'getByLabel("邮箱")' },
      },
      {
        id: '0190a5e6-0000-7000-8000-000000000713',
        sessionId,
        timestampMs: 2_500,
        kind: 'input',
        value: 'abc@test.com',
        target: { tag: 'input', textSnippet: '邮箱', playwrightLocator: 'getByLabel("邮箱")' },
      },
      {
        id: '0190a5e6-0000-7000-8000-000000000714',
        sessionId,
        timestampMs: 4_000,
        kind: 'click',
        target: { tag: 'button', textSnippet: '提交', playwrightLocator: 'getByRole("button", { name: "提交" })' },
      },
      {
        id: '0190a5e6-0000-7000-8000-000000000715',
        sessionId,
        timestampMs: 4_400,
        kind: 'click',
        target: { tag: 'button', textSnippet: '提交', playwrightLocator: 'getByRole("button", { name: "提交" })' },
      },
      {
        id: '0190a5e6-0000-7000-8000-000000000716',
        sessionId,
        timestampMs: 4_900,
        kind: 'click',
        target: { tag: 'button', textSnippet: '提交', playwrightLocator: 'getByRole("button", { name: "提交" })' },
      },
      {
        id: '0190a5e6-0000-7000-8000-000000000717',
        sessionId,
        timestampMs: 6_000,
        kind: 'network_error',
        errorDetail: {
          message: 'UNIQUE_ERR_500_BODY',
          requestUrl: 'https://shop.example/api/pay',
          httpStatus: 500,
        },
        sourceHint: {
          framework: 'react19',
          componentStack: ['PayForm'],
          resolutionMethod: 'debugStack_sourcemap',
          filePath: 'src/pay.ts',
          line: 88,
        },
      },
    ];
    const transcripts = [
      { startMs: 1_000, endMs: 2_000, text: '先填邮箱' },
      { startMs: 2_400, endMs: 3_500, text: '然后点提交' },
    ];
    const keyframes: FrameReference[] = [
      { id: frameA, timestampMs: 4_000, source: 'click' },
      { id: frameB, timestampMs: 6_000, source: 'scene' },
    ];

    const timeline = buildInterleavedNarrativeTimeline(transcripts, events, keyframes);

    // Consecutive inputs collapsed to final value only
    expect(timeline).toContain('abc@test.com');
    expect(timeline).not.toContain('输入了「a」');
    expect(timeline).not.toContain('输入了「abc@test」');

    // Rapid duplicate clicks collapsed with ×3
    expect(timeline).toContain('×3');
    expect(timeline.match(/点击了「提交」按钮/g)).toHaveLength(1);

    // Adjacent short transcripts merged into 1 voice line
    expect(timeline.match(/用户口述/g)).toHaveLength(1);
    expect(timeline).toContain('先填邮箱');
    expect(timeline).toContain('然后点提交');

    // Error message appears ONCE (never duplicated in tech clues table)
    expect(timeline.match(/UNIQUE_ERR_500_BODY/g)).toHaveLength(1);
    expect(timeline).toContain('src/pay.ts:88');

    // Uses short F01/F02 frame handle in timeline instead of 36-char UUIDs
    expect(timeline).toContain('[图:F01]');
    expect(timeline).not.toContain(`[可配图: ${frameA}]`);
  });

  it('switches tech clues from inline to progressive on-demand manifest when >6 clues', () => {
    const manyEvents: CapturedEvent[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `0190a5e6-0000-7000-8000-0000000007${String(20 + idx).padStart(2, '0')}`,
      sessionId,
      timestampMs: (idx + 1) * 3_000,
      kind: 'click',
      target: {
        tag: 'button',
        textSnippet: `操作按钮${idx + 1}`,
        playwrightLocator: `getByRole("button", { name: "操作按钮${idx + 1}" }).nth(${idx})`,
      },
      sourceHint: {
        framework: 'react19',
        componentStack: [`Panel${idx + 1}`],
        resolutionMethod: 'debugStack_sourcemap',
        filePath: `src/components/Panel${idx + 1}.tsx`,
        line: 10 + idx,
      },
    }));

    const timeline = buildInterleavedNarrativeTimeline([], manyEvents, []);
    expect(timeline).toContain('按需技术线索目录');
    expect(timeline).toContain('search_session_evidence');
    expect(timeline).not.toContain('getByRole("button", { name: "操作按钮12" })');
  });

  it('maps F01..Fn aliases back to canonical screenshotIds in normalizeBlockPayload and inspect_frame', async () => {
    const keyframes: FrameReference[] = [
      { id: frameA, timestampMs: 3_000, source: 'click' },
      { id: frameB, timestampMs: 9_000, source: 'mark' },
    ];
    const { aliasToId } = buildFrameAliasMap(keyframes);
    const available = new Set([frameA, frameB]);

    const normalized = normalizeBlockPayload(
      {
        type: 'issue_card',
        severity: 'high',
        title: '按钮无响应',
        summary: '点击后无反馈',
        screenshotId: 'F01',
        screenshots: [{ screenshotId: 'f02', caption: '标记帧' }],
      },
      undefined,
      undefined,
      available,
      aliasToId,
    ) as Record<string, unknown>;

    expect(normalized.screenshotId).toBe(frameA);
    expect((normalized.screenshots as Array<{ screenshotId: string }>)[0]?.screenshotId).toBe(frameB);

    const inspectSpy = vi.fn(async (id: string) => ({
      screenshotId: id,
      timestampMs: 3_000,
      cropped: false,
      image: { data: 'QQ==', mimeType: 'image/webp' },
      index: `[INSPECT_FRAME] id=${id} time=00:03`,
    }));
    const tools = toAgentTools(
      { sessionId, inspectFrame: inspectSpy },
      { items: [], documents: [] },
      { availableFrameIds: available, frameAliasMap: aliasToId },
    );
    const inspectTool = tools.find((t) => t.name === 'inspect_frame')!;
    await inspectTool.execute('c-alias', { screenshotId: 'F01' }, undefined);
    expect(inspectSpy).toHaveBeenCalledWith(frameA, undefined, expect.any(AbortSignal));

    const frameIndexText = buildFrameIndex(
      [{ blob: new Blob(['a']), references: [keyframes[0]!] }],
      keyframes,
    );
    expect(frameIndexText).toContain('[F01]');
    expect(frameIndexText).toContain('[F02]');
  });

  it('uses Coarse-to-Fine visual funnel (1 run, <=4 images) for 14-frame sessions and populates frameVisionCache', async () => {
    fakeBrowser.reset();
    vi.stubGlobal('chrome', fakeBrowser);
    vi.stubGlobal('indexedDB', new IDBFactory());
    const sheetSpy = vi
      .spyOn(contactSheets, 'createContactSheet')
      .mockResolvedValue(new Blob(['contact-sheet-webp'], { type: 'image/webp' }));
    const storage = createStorage(await openWalkthroughDB());
    const longSessionId = '0190a5e6-0000-7000-8000-000000000750';
    const session: WalkthroughSession = {
      id: longSessionId,
      title: '长走查录制',
      mode: 'tab',
      outputTemplateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      userGoalPrompt: '',
      pageContext: {
        url: 'https://app.example/dashboard',
        title: 'Dashboard',
        viewport: { width: 1280, height: 720 },
        userAgent: 'test',
        frameworkDetected: 'react19',
      },
      startedAt: 1_765_000_000_000,
      endedAt: 1_765_000_042_000,
      durationMs: 42_000,
      status: 'ready',
    };
    await putSession(storage, session);

    const frameIds: string[] = [];
    for (let i = 0; i < 14; i += 1) {
      const fid = `0190a5e6-0000-7000-8000-0000000007${String(60 + i).padStart(2, '0')}`;
      frameIds.push(fid);
      await putScreenshot(storage, {
        id: fid,
        sessionId: longSessionId,
        timestampMs: (i + 1) * 2_500,
        original: new Blob([`frame-${i}`], { type: 'image/webp' }),
        cleanWebp: new Blob([`frame-${i}`], { type: 'image/webp' }),
        width: 1280,
        height: 720,
        mimeType: 'image/webp',
        frameNumber: i + 1,
        generatedKeyframe: true,
        ...(i === 5
          ? { visualAnchor: { nx: 0.5, ny: 0.5, label: '「导出报表」按钮', actionKind: 'manual_mark' } }
          : {}),
      });
    }
    await putEvent(storage, {
      id: '0190a5e6-0000-7000-8000-000000000790',
      sessionId: longSessionId,
      timestampMs: 15_000,
      kind: 'manual_mark',
      screenshotId: frameIds[5],
      value: '这里导出卡顿',
    });

    const profile: ModelProfile = {
      id: 'funnel-profile',
      profileName: 'Funnel VLM',
      protocol: 'openai_compatible',
      baseUrl: 'https://vlm.example/v1',
      modelId: 'vlm-funnel',
      customHeaders: {},
      extraBody: {},
      builtIn: false,
      capabilities: {
        supportsNativeVideo: 'none',
        supportsMixedVideoAndImage: false,
        supportsMultiImage: true,
        maxImagesPerTurn: 8,
        supportsNativeAudio: false,
        supportsStructuredOutput: 'prompt_fallback',
        supportsToolCalling: true,
        maxPayloadMB: 20,
      },
    };

    let callCount = 0;
    const requestCompletion = vi.fn(
      async (_profileId: string, _body: Record<string, unknown>) => {
      callCount += 1;
      if (callCount === 1) {
        return {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'c-init',
                    type: 'function',
                    function: {
                      name: 'init_report',
                      arguments: JSON.stringify({ title: '报表导出诊断', subtitle: '导出按钮卡顿。' }),
                    },
                  },
                  {
                    id: 'c-issue',
                    type: 'function',
                    function: {
                      name: 'add_report_block',
                      arguments: JSON.stringify({
                        blockType: 'issue_card',
                        payload: {
                          severity: 'high',
                          title: '导出按钮卡顿',
                          summary: '点击导出报表按钮后长时间无响应。',
                          screenshotId: 'F06',
                          screenshots: [{ screenshotId: 'F06', caption: '点击导出报表后进度条卡住' }],
                        },
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: '已完成报表导出诊断报告。' },
          },
        ],
      };
    });

    const store = new Map<string, unknown>();
    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async (id) => (id === longSessionId ? session : undefined) },
      sessionStorage: {
        get: async (k) => store.get(k),
        set: async (k, v) => { store.set(k, v); },
        remove: async (k) => { store.delete(k); },
      },
      profiles: async () => [profile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
    });

    const res = await service.organize({
      sessionId: longSessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    });
    expect(res.ok).toBe(true);

    // Must run a SINGLE agent turn sequence (2 LLM calls: tool round + final text), NOT 2+ batch loops!
    expect(requestCompletion).toHaveBeenCalledTimes(2);
    const firstBody = (requestCompletion.mock.calls[0]?.[1] ?? {}) as {
      messages?: Array<{ role: string; content: unknown }>;
    };
    const firstUser = firstBody.messages?.find((m) => m.role === 'user');
    const attachedImages = Array.isArray(firstUser?.content)
      ? firstUser.content.filter((p) => (p as { type?: string }).type === 'image_url')
      : [];
    // Coarse-to-fine funnel builds contact sheets + high-priority original and caps Turn-1 at <=4 images!
    expect(sheetSpy).toHaveBeenCalled();
    expect(attachedImages.length).toBeGreaterThan(0);
    expect(attachedImages.length).toBeLessThanOrEqual(4);

    // frameVisionCache was populated with caption/anchor for F06 (frameIds[5])!
    const cached = await listFrameVisionCacheBySession(storage, longSessionId);
    expect(cached.some((entry) => entry.screenshotId === frameIds[5])).toBe(true);
    sheetSpy.mockRestore();
    storage.db.close();
  });
});

describe('Context Optimization Phase 3 — Cache-friendly L1, inter-run boundary pruning & protocol-aware reasoning replay', () => {
  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  it('prunes completed turn history at boundary: folds large write args, injects frameVisionCache notes, masks large reads, and strips stale report outlines', () => {
    const hugeBlockSummary = '非常详尽的复现分析与上下文'.repeat(80);
    const frameNotes = new Map<string, string>([[frameA, '点击导出报表后进度条卡住']]);
    const prior: AgentMessage[] = [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              '会话页面：Dashboard (https://app.example)',
              '<current_report_state>\n已有报告《旧版标题》，当前模块列表：\n1. [blockId=hero-1] (hero) 旧版标题\n2. [blockId=issue_card-1] (issue_card) 旧问题\n</current_report_state>',
              '【用户指令】\n整理这份录屏',
            ].join('\n\n'),
          },
          { type: 'image', data: 'IMG_BASE64_DATA', mimeType: 'image/webp' },
        ],
        timestamp: 1,
      } satisfies UserMessage,
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call-inspect',
            name: 'inspect_frame',
            arguments: { screenshotId: frameA },
          },
        ],
        api: 'walkthrough-openai_compatible',
        provider: 'walkthrough',
        model: 'gpt-4o',
        usage: zeroUsage,
        stopReason: 'toolUse',
        timestamp: 2,
      } satisfies AssistantMessage,
      {
        role: 'toolResult',
        toolCallId: 'call-inspect',
        toolName: 'inspect_frame',
        content: [
          { type: 'text', text: JSON.stringify({ screenshotId: frameA, timestampMs: 3000 }) },
          { type: 'image', data: 'INSPECT_BASE64', mimeType: 'image/webp' },
        ],
        isError: false,
        timestamp: 3,
      } satisfies ToolResultMessage,
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call-write-1',
            name: 'add_report_block',
            arguments: {
              blockType: 'issue_card',
              payload: {
                severity: 'blocker',
                title: '导出报表卡死',
                summary: hugeBlockSummary,
              },
            },
          },
        ],
        api: 'walkthrough-openai_compatible',
        provider: 'walkthrough',
        model: 'gpt-4o',
        usage: zeroUsage,
        stopReason: 'toolUse',
        timestamp: 4,
      } satisfies AssistantMessage,
      {
        role: 'toolResult',
        toolCallId: 'call-write-1',
        toolName: 'add_report_block',
        content: [{ type: 'text', text: '{"blockId":"issue_card-1","totalBlocks":2}' }],
        isError: false,
        timestamp: 5,
      } satisfies ToolResultMessage,
      {
        role: 'assistant',
        content: [{ type: 'text', text: '已生成初版报告。' }],
        api: 'walkthrough-openai_compatible',
        provider: 'walkthrough',
        model: 'gpt-4o',
        usage: zeroUsage,
        stopReason: 'stop',
        timestamp: 6,
      } satisfies AssistantMessage,
    ];

    const pruned = pruneCompletedTurnHistory(prior, { frameNotes });
    expect(pruned.foldedWriteToolCalls).toBe(1);
    expect(pruned.evictedImages).toBe(2);
    expect(pruned.strippedOutlines).toBe(1);

    // Stale report outline removed from older user turn
    const user0Text = ((pruned.messages[0] as UserMessage).content as Array<{ type: string; text?: string }>)
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    expect(user0Text).not.toContain('旧版标题');
    expect(user0Text).toContain('整理这份录屏');

    // Evicted inspect_frame image injects semantic frameVisionCache summary!
    const inspectResultText = ((pruned.messages[2] as ToolResultMessage).content as Array<{ type: string; text?: string }>)
      .map((p) => p.text ?? '')
      .join('\n');
    expect(inspectResultText).toContain('点击导出报表后进度条卡住');
    expect((pruned.messages[2] as ToolResultMessage).content.some((p) => p.type === 'image')).toBe(false);

    // Large committed add_report_block arguments folded into valid compact JSON receipt while keeping toolCall.id!
    const writeAsst = pruned.messages[3] as AssistantMessage;
    const foldedCall = writeAsst.content[0];
    expect(foldedCall?.type).toBe('toolCall');
    if (foldedCall?.type === 'toolCall') {
      expect(foldedCall.id).toBe('call-write-1');
      expect(foldedCall.name).toBe('add_report_block');
      expect(foldedCall.arguments).toMatchObject({
        _folded: true,
        blockType: 'issue_card',
        title: '导出报表卡死',
      });
      expect(JSON.stringify(foldedCall.arguments).length).toBeLessThan(260);
    }
  });

  it('keeps active intra-run toolResults append-only when below CACHE_FRIENDLY_L1_RATIO (KV-cache stability)', async () => {
    expect(CACHE_FRIENDLY_L1_RATIO).toBe(0.55);
    fakeBrowser.reset();
    vi.stubGlobal('chrome', fakeBrowser);
    vi.stubGlobal('indexedDB', new IDBFactory());
    const storage = createStorage(await openWalkthroughDB());
    const cacheSessionId = '0190a5e6-0000-7000-8000-000000000795';
    const session: WalkthroughSession = {
      id: cacheSessionId,
      title: '缓存稳定测试',
      mode: 'tab',
      outputTemplateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      userGoalPrompt: '',
      pageContext: {
        url: 'https://cache.example',
        title: 'Cache',
        viewport: { width: 1280, height: 720 },
        userAgent: 'test',
        frameworkDetected: 'react19',
      },
      startedAt: 1_765_000_000_000,
      endedAt: 1_765_000_015_000,
      durationMs: 15_000,
      status: 'ready',
    };
    await putSession(storage, session);
    await putScreenshot(storage, {
      id: frameA,
      sessionId: cacheSessionId,
      timestampMs: 3_000,
      original: new Blob(['img'], { type: 'image/webp' }),
      cleanWebp: new Blob(['img'], { type: 'image/webp' }),
      width: 1280,
      height: 720,
      mimeType: 'image/webp',
      frameNumber: 1,
      generatedKeyframe: true,
    });
    // Seed large event evidence so get_session_evidence returns >1200 chars
    for (let i = 0; i < 15; i += 1) {
      await putEvent(storage, {
        id: `0190a5e6-0000-7000-8000-0000000008${String(10 + i).padStart(2, '0')}`,
        sessionId: cacheSessionId,
        timestampMs: (i + 1) * 500,
        kind: 'click',
        target: {
          tag: 'button',
          textSnippet: `按钮_${i}_` + '描述'.repeat(20),
          playwrightLocator: `getByRole("button", { name: "btn_${i}" })`,
        },
      });
    }

    const profile: ModelProfile = {
      id: 'cache-profile',
      profileName: 'Cache Model',
      protocol: 'openai_compatible',
      baseUrl: 'https://cache.example/v1',
      modelId: 'gpt-4o',
      customHeaders: {},
      extraBody: {},
      builtIn: false,
      capabilities: {
        supportsNativeVideo: 'none',
        supportsMixedVideoAndImage: false,
        supportsMultiImage: true,
        maxImagesPerTurn: 8,
        supportsNativeAudio: false,
        supportsStructuredOutput: 'prompt_fallback',
        supportsToolCalling: true,
        maxPayloadMB: 20,
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
      },
    };

    const capturedBodies: Array<{ messages?: Array<{ role: string; content: unknown }> }> = [];
    let step = 0;
    const requestCompletion = vi.fn(
      async (_profileId: string, body: Record<string, unknown>) => {
        capturedBodies.push(body as { messages?: Array<{ role: string; content: unknown }> });
        step += 1;
        if (step === 1) {
          return {
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'tc-ev1', type: 'function', function: { name: 'get_session_evidence', arguments: '{}' } }],
              },
            }],
          };
        }
        if (step === 2) {
          return {
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'tc-init', type: 'function', function: { name: 'init_report', arguments: JSON.stringify({ title: '测试报告', subtitle: '结论' }) } }],
              },
            }],
          };
        }
        if (step === 3) {
          return {
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{
                  id: 'tc-blk',
                  type: 'function',
                  function: { name: 'add_report_block', arguments: JSON.stringify({ blockType: 'narrative', payload: { body: '核心正文内容。' } }) },
                }],
              },
            }],
          };
        }
        if (step === 4) {
          return {
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'tc-cur', type: 'function', function: { name: 'get_current_report', arguments: JSON.stringify({ mode: 'outline' }) } }],
              },
            }],
          };
        }
        return {
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '全部完成。' } }],
        };
      },
    );

    const store = new Map<string, unknown>();
    const service = createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async (id) => (id === cacheSessionId ? session : undefined) },
      sessionStorage: {
        get: async (k) => store.get(k),
        set: async (k, v) => { store.set(k, v); },
        remove: async (k) => { store.delete(k); },
      },
      profiles: async () => [profile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
    });

    const res = await service.organize({
      sessionId: cacheSessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    });
    expect(res.ok).toBe(true);
    expect(capturedBodies.length).toBe(5);

    // At subturn 5 (still well below 55% of 128k), the earlier toolResult from subturn 1 (`tc-ev1`)
    // MUST remain byte-for-byte identical to subturn 2 (append-only prefix for KV-cache hits)!
    const msgAtStep2 = JSON.stringify(capturedBodies[1]?.messages?.[3]);
    const msgAtStep5 = JSON.stringify(capturedBodies[4]?.messages?.[3]);
    expect(msgAtStep5).toBe(msgAtStep2);
    expect(msgAtStep5).not.toContain('历史工具输出已折叠');
    storage.db.close();
  });

  it('applies protocol-aware inter-turn reasoning replay: strips old completed reasoning_content while keeping active-turn reasoning', async () => {
    const baseProfile: ModelProfile = {
      id: 'thinking-profile',
      profileName: 'Thinking',
      protocol: 'openai_compatible',
      baseUrl: 'https://api.example/v1',
      modelId: 'qwen3-thinking',
      thinkingDepth: 'medium',
      customHeaders: {},
      extraBody: {},
      builtIn: false,
      capabilities: {
        supportsNativeVideo: 'none',
        supportsMixedVideoAndImage: false,
        supportsMultiImage: true,
        maxImagesPerTurn: 8,
        supportsNativeAudio: false,
        supportsStructuredOutput: 'prompt_fallback',
        supportsToolCalling: true,
        maxPayloadMB: 20,
      },
    };

    const messages: Message[] = [
      { role: 'user', content: '第一轮问题', timestamp: 1 },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '第一轮工具前思考' },
          { type: 'toolCall', id: 'tc-old', name: 'init_report', arguments: { title: 'A', subtitle: 'B' } },
        ],
        api: 'walkthrough-openai_compatible',
        provider: 'walkthrough',
        model: 'qwen3-thinking',
        usage: zeroUsage,
        stopReason: 'toolUse',
        timestamp: 2,
      },
      {
        role: 'toolResult',
        toolCallId: 'tc-old',
        toolName: 'init_report',
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        timestamp: 3,
      },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '第一轮最终总结思考' },
          { type: 'text', text: '第一轮完成' },
        ],
        api: 'walkthrough-openai_compatible',
        provider: 'walkthrough',
        model: 'qwen3-thinking',
        usage: zeroUsage,
        stopReason: 'stop',
        timestamp: 4,
      },
      { role: 'user', content: '第二轮微调', timestamp: 5 },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '第二轮正在执行的思考' },
          { type: 'toolCall', id: 'tc-now', name: 'get_current_report', arguments: { mode: 'outline' } },
        ],
        api: 'walkthrough-openai_compatible',
        provider: 'walkthrough',
        model: 'qwen3-thinking',
        usage: zeroUsage,
        stopReason: 'toolUse',
        timestamp: 6,
      },
      {
        role: 'toolResult',
        toolCallId: 'tc-now',
        toolName: 'get_current_report',
        content: [{ type: 'text', text: '{"exists":true}' }],
        isError: false,
        timestamp: 7,
      },
    ];

    // Standard model with thinkingDepth: strips ALL earlier-turn reasoning_content, keeps active-turn reasoning_content
    const transcript = { messages } as unknown as WalkthroughTranscript;
    const stdBody = (await buildStreamBody(baseProfile, transcript)) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(stdBody.messages[1]).not.toHaveProperty('reasoning_content');
    expect(stdBody.messages[3]).not.toHaveProperty('reasoning_content');
    expect(stdBody.messages[5]).toMatchObject({ reasoning_content: '第二轮正在执行的思考' });

    // DeepSeek reasoner: strips completed non-tool-call final reply reasoning, keeps active-turn + tool-call reasoning
    const dsProfile: ModelProfile = { ...baseProfile, modelId: 'deepseek-reasoner' };
    const dsBody = (await buildStreamBody(dsProfile, transcript)) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(dsBody.messages[1]).toMatchObject({ reasoning_content: '第一轮工具前思考' });
    expect(dsBody.messages[3]).not.toHaveProperty('reasoning_content');
    expect(dsBody.messages[5]).toMatchObject({ reasoning_content: '第二轮正在执行的思考' });
  });
});
