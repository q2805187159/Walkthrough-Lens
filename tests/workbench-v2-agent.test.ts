import 'fake-indexeddb/auto';
import { fakeBrowser } from '@webext-core/fake-browser';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILT_IN_OUTPUT_TEMPLATES,
  DEFAULT_OUTPUT_TEMPLATE_ID,
  resolveOutputTemplate,
} from '../src/ai/outputTemplates';
import { AGENT_TOOL_LABELS, toAgentTools } from '../src/ai/agentTools';
import {
  WorkbenchToolCallSchema,
  stageWorkbenchTool,
  type WorkbenchToolRecords,
} from '../src/ai/workbenchTools';
import {
  buildDurationBudgetInstruction,
  buildSessionEvidencePage,
  buildWorkbenchSystemPrompt,
} from '../src/background/workbenchEvidence';
import { createWorkbenchService } from '../src/background/workbench';
import { ModelEndpointError } from '../src/background/modelProxy';
import { parseReportDocument } from '../src/report/schema';
import {
  createStorage,
  listAgentTranscript,
  listChatMessagesBySession,
  listDocumentsBySession,
  openWalkthroughDB,
  putEvent,
  putScreenshot,
  putSession,
  putTranscriptSegment,
  type Storage,
} from '../src/storage/db';
import type { ModelProfile, WalkthroughSession } from '../src/types/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000801';
const frame1 = '0190a5e6-0000-7000-8000-000000000802';
const extraFrameId = '0190a5e6-0000-7000-8000-000000000803';

const toolProfile: ModelProfile = {
  id: 'v2-agent-profile',
  profileName: 'V2 Agent',
  protocol: 'openai_compatible',
  baseUrl: 'https://agent.example/v1',
  modelId: 'v2-model',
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

function makeShortSession(durationMs = 18_000): WalkthroughSession {
  return {
    id: sessionId,
    title: '结账短录屏',
    mode: 'tab',
    outputTemplateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    userGoalPrompt: '',
    pageContext: {
      url: 'https://shop.example.test/checkout',
      title: 'Checkout',
      viewport: { width: 1280, height: 720 },
      userAgent: 'test',
      frameworkDetected: 'react19',
    },
    startedAt: 1_765_000_000_000,
    endedAt: 1_765_000_000_000 + durationMs,
    durationMs,
    status: 'ready',
  };
}

function toolRound(...calls: Array<[name: string, args: Record<string, unknown>]>) {
  return {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: calls.map(([name, args], idx) => ({
            id: `call-${idx + 1}-${name}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        },
      },
    ],
  };
}

function textRound(content: string) {
  return {
    choices: [
      {
        finish_reason: 'stop',
        message: { role: 'assistant', content },
      },
    ],
  };
}

describe('V2 Preset Skills & Duration-Aware Pruning Prompt', () => {
  it('sets builtin:auto-smart as default and provides the exact 5 built-in skills', () => {
    expect(DEFAULT_OUTPUT_TEMPLATE_ID).toBe('builtin:auto-smart');
    expect(BUILT_IN_OUTPUT_TEMPLATES.map((t) => t.id)).toEqual([
      'builtin:auto-smart',
      'builtin:bug-diagnosis',
      'builtin:sop-guide',
      'builtin:test-spec',
      'builtin:ux-review',
    ]);
    // Legacy template ids resolve gracefully
    expect(resolveOutputTemplate(BUILT_IN_OUTPUT_TEMPLATES, 'builtin:walkthrough-review')?.id).toBe(
      'builtin:bug-diagnosis',
    );
    expect(resolveOutputTemplate(BUILT_IN_OUTPUT_TEMPLATES, 'builtin:sop-tutorial')?.id).toBe(
      'builtin:sop-guide',
    );
  });

  it('enforces strict duration-based block budgets and pruning rules in system prompt', () => {
    const shortBudget = buildDurationBudgetInstruction(18_000);
    expect(shortBudget).toContain('30 秒');
    expect(shortBudget).toMatch(/2\s*[至-]\s*4/);

    const mediumBudget = buildDurationBudgetInstruction(90_000);
    expect(mediumBudget).toMatch(/4\s*[至-]\s*7/);

    const longBudget = buildDurationBudgetInstruction(240_000);
    expect(longBudget).toMatch(/6\s*[至-]\s*12/);

    const prompt = buildWorkbenchSystemPrompt(
      BUILT_IN_OUTPUT_TEMPLATES[0]!.systemPrompt,
      [],
      [],
      18_000,
    );
    expect(prompt).toContain('先理解');
    expect(prompt).toContain('剪枝');
    expect(prompt).toContain('techDetails');
    expect(prompt).toContain('探针实测');
    expect(prompt).toContain('init_report');
    expect(prompt).toContain('add_report_block');
  });
});

describe('V3 7-Tool Atomic Report Builder', () => {
  it('exposes the 10 flat atomic tools (including inspect_frame, search_session_evidence, reorder_report_blocks) without oneOf/anyOf bloat', () => {
    const tools = toAgentTools({ sessionId }, { items: [], documents: [] }, {});
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_report_block',
      'get_current_report',
      'get_session_evidence',
      'init_report',
      'inspect_frame',
      'remove_report_block',
      'reorder_report_blocks',
      'request_extra_frame',
      'search_session_evidence',
      'update_report_block',
    ]);
    expect(Object.keys(AGENT_TOOL_LABELS).sort()).toEqual(tools.map((t) => t.name).sort());

    const addTool = tools.find((t) => t.name === 'add_report_block')!;
    const serialized = JSON.stringify(addTool.parameters);
    expect(serialized).not.toContain('"oneOf"');
    expect(serialized).not.toContain('"anyOf"');
    expect(serialized).toContain('"blockType"');
    expect(serialized).toContain('"visual_flow"');
    expect(serialized).toContain('"narrative"');

    // Old legacy tool names must be rejected
    expect(WorkbenchToolCallSchema.safeParse({ tool: 'create_item', args: { title: 'x', confidence: 1 } }).success).toBe(false);
    expect(WorkbenchToolCallSchema.safeParse({ tool: 'get_session_telemetry', args: { fromMs: 0, toMs: 1000 } }).success).toBe(false);
    expect(WorkbenchToolCallSchema.safeParse({ tool: 'append_document_section', args: { documentId: sessionId, sectionMarkdown: 'x' } }).success).toBe(false);
  });

  it('executes init_report, add_report_block, update_report_block, remove_report_block with undo support', async () => {
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    const init = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'init_report',
      args: {
        title: '支付异常诊断',
        subtitle: '点击支付返回 500 且无提示。',
        badge: { text: 'Bug 诊断', tone: 'danger' },
        meta: [{ label: '时长', value: '00:18' }],
      },
    });
    expect(init.data).toMatchObject({ heroBlockId: 'hero-1' });

    const added = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'add_report_block',
      args: {
        block: {
          type: 'callout',
          tone: 'warning',
          title: '核心结论',
          body: '缺少 `couponId` 导致 500。',
        },
      },
    });
    const blockId = (added.data as { blockId: string }).blockId;
    expect(blockId).toBeTruthy();

    const updated = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'update_report_block',
      args: {
        blockId,
        block: {
          type: 'callout',
          tone: 'danger',
          title: '更新后结论',
          body: '阻断支付主流程。',
        },
      },
    });
    expect(updated.data).toMatchObject({ blockId });
    expect(parseReportDocument(records.documents[0]?.reportJson)?.blocks[1]).toMatchObject({
      id: blockId,
      title: '更新后结论',
    });

    const removed = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'remove_report_block',
      args: { blockId },
    });
    expect(removed.data).toMatchObject({ removedBlockId: blockId, totalBlocks: 1 });
    await removed.undo?.();
    expect(parseReportDocument(records.documents[0]?.reportJson)?.blocks).toHaveLength(2);

    // Removing hero block must fail
    await expect(
      stageWorkbenchTool({ sessionId }, records, {
        tool: 'remove_report_block',
        args: { blockId: 'hero-1' },
      }),
    ).rejects.toThrow(/封面|hero/i);
  });

  it('returns full evidence in one call for short recordings via buildSessionEvidencePage', () => {
    const page = buildSessionEvidencePage(
      [{ startMs: 1000, endMs: 5000, text: '点支付报错了' }],
      [
        {
          id: 'e1',
          sessionId,
          timestampMs: 4000,
          kind: 'network_error',
          errorDetail: { message: 'Internal Server Error', requestUrl: '/api/orders', httpStatus: 500 },
        },
      ],
      [{ id: frame1, timestampMs: 4000, source: 'click' }],
      {},
    );
    expect(page.transcripts).toHaveLength(1);
    expect(page.errors).toHaveLength(1);
    expect(page.keyframes).toEqual([{ id: frame1, timeLabel: '00:04', timestampMs: 4000, source: 'click' }]);
    expect(page.truncated).toBe(false);
  });
});

describe('V2 Workbench Service End-to-End Loop', () => {
  let storage: Storage;
  const state = new Map<string, unknown>();

  beforeEach(async () => {
    fakeBrowser.reset();
    vi.stubGlobal('chrome', { storage: fakeBrowser.storage });
    vi.stubGlobal('indexedDB', new IDBFactory());
    state.clear();
    storage = createStorage(await openWalkthroughDB());
    await putSession(storage, makeShortSession(18_000));
    await putTranscriptSegment(storage, {
      id: '0190a5e6-0000-7000-8000-000000000810',
      sessionId,
      startMs: 2_000,
      endMs: 12_000,
      text: '点立即支付接口直接返回 500，按钮还灰了。',
      provider: 'fixture',
    });
    await putEvent(storage, {
      id: '0190a5e6-0000-7000-8000-000000000811',
      sessionId,
      timestampMs: 8_000,
      kind: 'click',
      target: { tag: 'button', playwrightLocator: 'getByRole("button", { name: "立即支付" })' },
      sourceHint: {
        framework: 'react19',
        componentStack: ['CheckoutForm'],
        filePath: 'src/CheckoutForm.tsx',
        line: 88,
        column: 2,
        resolutionMethod: 'debugStack_sourcemap',
      },
    });
    await putScreenshot(storage, {
      id: frame1,
      sessionId,
      timestampMs: 8_000,
      width: 1280,
      height: 720,
      original: new Blob(['frame-1'], { type: 'image/png' }),
      cleanWebp: new Blob(['frame-1'], { type: 'image/webp' }),
      compressed: new Blob(['frame-1'], { type: 'image/webp' }),
      mimeType: 'image/png',
      generatedKeyframe: true,
      frameNumber: 1,
      visualAnchor: {
        nx: 0.65,
        ny: 0.42,
        box: { x: 0.6, y: 0.38, w: 0.1, h: 0.08 },
        label: '立即支付',
        actionKind: 'click',
      },
    });
  });

  function makeService(
    requestCompletion: (
      profileId: string,
      body: Record<string, unknown>,
      options?: { signal?: AbortSignal },
    ) => Promise<unknown>,
    profiles: ModelProfile[] = [toolProfile],
    requestExtraFrame?: (sid: string, ts: number, signal?: AbortSignal) => Promise<unknown>,
  ) {
    return createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeShortSession(18_000) },
      sessionStorage: {
        get: async (key) => state.get(key),
        set: async (key, value) => {
          state.set(key, value);
        },
        remove: async (key) => {
          state.delete(key);
        },
      },
      profiles: async () => profiles,
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      requestExtraFrame,
    });
  }

  it('completes 6-tool closed loop (evidence -> extra frame -> init -> blocks -> update -> undo) and strips hallucinated refs', async () => {
    const requestExtraFrame = vi.fn(async () => {
      await putScreenshot(storage, {
        id: extraFrameId,
        sessionId,
        timestampMs: 12_000,
        width: 1280,
        height: 720,
        original: new Blob(['extra-hd'], { type: 'image/png' }),
        mimeType: 'image/png',
        generatedKeyframe: true,
      });
      return { screenshotId: extraFrameId };
    });

    const requestCompletion = vi
      .fn()
      // Turn 1: inspect evidence + request extra frame
      .mockResolvedValueOnce(
        toolRound(
          ['get_session_evidence', {}],
          ['request_extra_frame', { timestampMs: 12_000 }],
        ),
      )
      // Turn 2: init_report + 2 concise blocks (including one hallucinated screenshot & one hallucinated filePath to verify sanitization)
      .mockResolvedValueOnce(
        toolRound(
          [
            'init_report',
            {
              title: '立即支付 500 故障诊断',
              subtitle: '点击支付返回 500 且按钮锁死。',
              badge: { text: 'Bug 诊断', tone: 'danger' },
              meta: [{ label: '时长', value: '00:18' }],
            },
          ],
          [
            'add_report_block',
            {
              block: {
                type: 'issue_card',
                severity: 'blocker',
                title: '支付接口 500',
                summary: '接口报错且按钮卡死。',
                screenshotId: extraFrameId,
                techDetails: {
                  sourceLabel: '探针实测',
                  filePath: 'src/CheckoutForm.tsx',
                  locator: 'getByRole("button", { name: "立即支付" })',
                },
              },
            },
          ],
          [
            'add_report_block',
            {
              block: {
                type: 'step_timeline',
                heading: '复现步骤',
                steps: [
                  {
                    stepNumber: 1,
                    title: '点击立即支付',
                    description: '直接提交订单。',
                    screenshotId: 'hallucinated-frame-id',
                  },
                ],
              },
            },
          ],
        ),
      )
      // Turn 3: final short natural-language summary
      .mockResolvedValueOnce(textRound('已为您生成精炼的支付故障诊断报告，共 3 个核心模块。'))
      // Follow-up chat turn: update block
      .mockResolvedValueOnce(
        toolRound([
          'update_report_block',
          {
            blockId: 'issue_card-1',
            block: {
              type: 'issue_card',
              severity: 'high',
              title: '支付接口 500（面向管理层版）',
              summary: '阻断用户完成支付。',
              screenshotId: extraFrameId,
              techDetails: {
                sourceLabel: '探针实测',
                filePath: 'src/FabricatedFile.tsx',
              },
            },
          },
        ]),
      )
      .mockResolvedValueOnce(textRound('已按汇报语气更新问题卡片。'));

    const service = makeService(requestCompletion, [toolProfile], requestExtraFrame);
    const organizeRes = await service.organize({
      sessionId,
      profileId: toolProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '',
    });

    expect('error' in organizeRes ? organizeRes.error : '').toBe('');
    expect(organizeRes).toMatchObject({ ok: true, view: 'document', undoAvailable: true });
    expect(requestExtraFrame).toHaveBeenCalledWith(sessionId, 12_000, expect.any(AbortSignal));
    // Verify extracted HD frame image was sent back to model on Turn 2
    expect(JSON.stringify(requestCompletion.mock.calls[1]?.[1])).toContain(
      `data:image/png;base64,${btoa('extra-hd')}`,
    );

    const docsAfterOrganize = await listDocumentsBySession(storage, sessionId);
    expect(docsAfterOrganize).toHaveLength(1);
    expect(docsAfterOrganize[0]?.currentVersion).toBe(1);
    const v1Report = parseReportDocument(docsAfterOrganize[0]?.reportJson);
    expect(v1Report?.blocks).toHaveLength(3);
    // Valid extraFrameId kept, hallucinated-frame-id stripped!
    expect(v1Report?.blocks[1]?.type === 'issue_card' && v1Report.blocks[1].screenshotId).toBe(extraFrameId);
    expect(v1Report?.blocks[1]?.type === 'issue_card' && v1Report.blocks[1].techDetails?.filePath).toBe('src/CheckoutForm.tsx');
    expect(v1Report?.blocks[2]?.type === 'step_timeline' && v1Report.blocks[2].steps[0]?.screenshotId).toBeUndefined();

    // Multi-turn revision bumps version to v2 and never leaks tool names into chat messages
    const chatRes = await service.chat({
      sessionId,
      profileId: toolProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '语气更面向老板汇报',
    });
    expect(chatRes).toMatchObject({ ok: true, view: 'document', undoAvailable: true });

    const docsAfterChat = await listDocumentsBySession(storage, sessionId);
    expect(docsAfterChat[0]?.currentVersion).toBe(2);
    expect(docsAfterChat[0]?.versions).toHaveLength(2);
    const v2Report = parseReportDocument(docsAfterChat[0]?.reportJson);
    expect(v2Report?.blocks[1]?.type === 'issue_card' && v2Report.blocks[1].title).toBe(
      '支付接口 500（面向管理层版）',
    );
    // Unverified fabricated filePath must be stripped!
    expect(
      v2Report?.blocks[1]?.type === 'issue_card' && v2Report.blocks[1].techDetails?.filePath,
    ).toBeUndefined();

    const chatMessages = await listChatMessagesBySession(storage, sessionId);
    expect(chatMessages.at(-1)?.content).toBe('已按汇报语气更新问题卡片。');
    expect(chatMessages.at(-1)?.content).not.toContain('update_report_block');

    // Single-step undo restores v1
    const undoRes = await service.undo(sessionId);
    expect(undoRes).toMatchObject({ ok: true, undoAvailable: false });
    const docsAfterUndo = await listDocumentsBySession(storage, sessionId);
    expect(docsAfterUndo[0]?.currentVersion).toBe(1);
    expect(parseReportDocument(docsAfterUndo[0]?.reportJson)?.blocks[1]).toMatchObject({
      title: '支付接口 500',
    });
  });

  it('gracefully degrades to concise Markdown -> ReportDocument for non-tool-calling models and 400 tool rejection without JSON errors', async () => {
    const legacyProfile: ModelProfile = {
      ...toolProfile,
      id: 'legacy-no-tools',
      capabilities: { ...toolProfile.capabilities, supportsToolCalling: false },
    };
    const markdownReply = [
      '# 结账按钮报错复盘',
      '',
      '点击立即支付后请求返回 500。',
      '',
      '## 复现步骤',
      '',
      `1. 点击右下角立即支付按钮 ![点击状态](screenshot:${frame1})`,
      '2. 观察页面无报错提示且按钮卡死',
    ].join('\n');

    const req1 = vi.fn().mockResolvedValueOnce(textRound(markdownReply));
    const service1 = makeService(req1, [legacyProfile]);
    const res1 = await service1.organize({
      sessionId,
      profileId: legacyProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '',
    });
    expect('error' in res1 ? res1.error : '').toBe('');
    expect(res1).toMatchObject({ ok: true, view: 'document' });
    const doc1 = (await listDocumentsBySession(storage, sessionId))[0];
    const report1 = parseReportDocument(doc1?.reportJson);
    expect(report1?.title).toBe('结账按钮报错复盘');
    expect(report1?.blocks[0]?.type).toBe('hero');
    expect(report1?.blocks.some((b) => b.type === 'step_timeline')).toBe(true);

    // Also test runtime 400 tool-rejection degradation
    const req2 = vi
      .fn()
      .mockRejectedValueOnce(new ModelEndpointError(400, 'tools parameter is not supported'))
      .mockResolvedValueOnce(textRound(markdownReply));
    const service2 = makeService(req2, [toolProfile]);
    const res2 = await service2.organize({
      sessionId,
      profileId: toolProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '',
    });
    expect(res2).toMatchObject({ ok: true, view: 'document' });
  });

  it('sends real multimodal images to tool-calling agent, auto-injects visualAnchor focus, supports flat payload & partial patch, and appends multi-turn transcripts', async () => {
    const requestCompletion = vi
      .fn()
      // Turn 1: flat { blockType, payload } with empty strings and English sourceLabel="probe"
      .mockResolvedValueOnce(
        toolRound(
          ['init_report', { title: '支付按钮异常', subtitle: '点击立即支付无响应。' }],
          [
            'add_report_block',
            {
              blockType: 'step_timeline',
              payload: {
                heading: '操作路径',
                steps: [
                  {
                    stepNumber: '1',
                    title: '点击立即支付',
                    description: '在结账页点击提交按钮。',
                    locator: '',
                    screenshotId: frame1,
                  },
                ],
              },
            },
          ],
          [
            'add_report_block',
            {
              blockType: 'issue_card',
              payload: {
                severity: 'P0',
                title: '支付提交失败',
                summary: '接口报错 500。',
                userImpact: '用户无法完成付款。',
                screenshotId: frame1,
                techDetails: {
                  sourceLabel: 'probe',
                  filePath: 'src/CheckoutForm.tsx',
                  errorMessage: '',
                },
              },
            },
          ],
        ),
      )
      .mockResolvedValueOnce(textRound('已为您完成初版报告构建。'))
      // Turn 2 (chat): call get_current_report + partial update_report_block (title only)
      .mockResolvedValueOnce(
        toolRound(
          ['get_current_report', {}],
          [
            'update_report_block',
            {
              blockId: 'issue_card-1',
              payload: { title: '支付提交失败（高优修复）' },
            },
          ],
        ),
      )
      .mockResolvedValueOnce(textRound('已更新问题卡标题并保留原有截图与技术线索。'));

    const service = makeService(requestCompletion, [toolProfile]);
    const res1 = await service.organize({
      sessionId,
      profileId: toolProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '',
    });
    expect(res1).toMatchObject({ ok: true, view: 'document' });

    // 1. Multimodal proof: first request MUST contain real base64 image data!
    const firstReqBody = JSON.stringify(requestCompletion.mock.calls[0]?.[1]);
    expect(firstReqBody).toContain('data:image/webp;base64,');

    // 2. Visual anchor auto-injected into step.focus and issue_card.focus, empty strings stripped, P0->blocker, probe->探针实测
    const doc1 = (await listDocumentsBySession(storage, sessionId))[0];
    const report1 = parseReportDocument(doc1?.reportJson);
    const stepBlock = report1?.blocks.find((b) => b.type === 'step_timeline');
    expect(stepBlock?.type === 'step_timeline' && stepBlock.steps[0]?.focus).toEqual({
      nx: 0.65,
      ny: 0.42,
      box: { x: 0.6, y: 0.38, w: 0.1, h: 0.08 },
      pinNumber: 1,
      pinLabel: '立即支付',
    });
    const issueBlock = report1?.blocks.find((b) => b.type === 'issue_card');
    expect(issueBlock?.type === 'issue_card' && issueBlock.severity).toBe('blocker');
    expect(issueBlock?.type === 'issue_card' && issueBlock.techDetails?.sourceLabel).toBe('探针实测');

    // 3. Partial patch via chat retains screenshotId & techDetails, and appends to agentTranscripts without erasing Turn 1!
    const res2 = await service.chat({
      sessionId,
      profileId: toolProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '把问题卡标题改醒目一点',
    });
    expect(res2).toMatchObject({ ok: true, view: 'document' });
    const report2 = parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson);
    const patchedIssue = report2?.blocks.find((b) => b.id === 'issue_card-1');
    expect(patchedIssue?.type === 'issue_card' && patchedIssue.title).toBe('支付提交失败（高优修复）');
    expect(patchedIssue?.type === 'issue_card' && patchedIssue.screenshotId).toBe(frame1);
    expect(patchedIssue?.type === 'issue_card' && patchedIssue.techDetails?.filePath).toBe('src/CheckoutForm.tsx');

    const transcript = await listAgentTranscript(storage, sessionId);
    const serialized = JSON.stringify(transcript?.messages ?? []);
    expect(serialized).toContain('已为您完成初版报告构建');
    expect(serialized).toContain('已更新问题卡标题并保留原有截图与技术线索');
  });

  it('allows Tier 4 text-only models to cite real screenshotIds and guards against cover-only organize runs', async () => {
    const textOnlyProfile: ModelProfile = {
      ...toolProfile,
      id: 'tier4-text-only',
      capabilities: { ...toolProfile.capabilities, supportsMultiImage: false, maxImagesPerTurn: 0 },
    };
    const requestCompletion = vi
      .fn()
      // Turn 1: only calls init_report -> triggers cover-only continuation!
      .mockResolvedValueOnce(toolRound(['init_report', { title: '纯文本模型报告', subtitle: '封面初稿。' }]))
      .mockResolvedValueOnce(textRound('封面建好了'))
      // Continuation turn: adds narrative + step_timeline citing real frame1
      .mockResolvedValueOnce(
        toolRound(
          ['add_report_block', { blockType: 'narrative', payload: { heading: '核心概述', body: '用户反馈结账失败。' } }],
          ['add_report_block', { blockType: 'step_timeline', payload: { heading: '关键步骤', steps: [{ stepNumber: 1, title: '点击支付', description: '触发报错。', screenshotId: frame1 }] } }],
        ),
      )
      .mockResolvedValueOnce(textRound('已补充完整报告内容。'));

    const service = makeService(requestCompletion, [textOnlyProfile]);
    const res = await service.organize({
      sessionId,
      profileId: textOnlyProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '',
    });
    expect(res).toMatchObject({ ok: true, view: 'document' });
    const report = parseReportDocument((await listDocumentsBySession(storage, sessionId))[0]?.reportJson);
    expect(report?.blocks.length).toBeGreaterThanOrEqual(3);
    const timeline = report?.blocks.find((b) => b.type === 'step_timeline');
    // Tier 4 text-only model MUST NOT have real frame1 stripped!
    expect(timeline?.type === 'step_timeline' && timeline.steps[0]?.screenshotId).toBe(frame1);
  });

  it('hydrates true multi-turn context without re-sending images, keeps system prompt prefix-stable, and supports manual compaction + L3 overflow recovery', async () => {
    const requestCompletion = vi
      .fn()
      // Organize Turn 1: init + block
      .mockResolvedValueOnce(
        toolRound(
          ['init_report', { title: '结账支付诊断', subtitle: '点击支付返回 500。' }],
          [
            'add_report_block',
            {
              blockType: 'issue_card',
              payload: {
                severity: 'blocker',
                title: '支付 500 故障',
                summary: '接口返回 500。',
                screenshotId: frame1,
              },
            },
          ],
        ),
      )
      .mockResolvedValueOnce(textRound('初版报告已生成。'))
      // Chat Turn 1 (hydrated multi-turn): should NOT re-attach base64 images, system prompt unchanged!
      .mockResolvedValueOnce(textRound('好的，我已了解上一轮结论，保持支付 500 为首要阻断项。'))
      // Manual compactContext() call using the active main model
      .mockResolvedValueOnce(
        textRound('## 用户核心目标与偏好\n聚焦支付 500 阻断问题\n## 关键录屏事实与已验证证据\nframe1 与 CheckoutForm.tsx:88'),
      )
      // Chat Turn 2 after compaction: first attempt returns 400 context overflow -> L3 forces retry on same model!
      .mockRejectedValueOnce(new ModelEndpointError(400, 'This model maximum context length is 128000 tokens'))
      // L3 forced compaction summary call
      .mockResolvedValueOnce(textRound('## 用户核心目标与偏好\n压缩后保留支付 500 结论'))
      // L3 same-model retry succeeds!
      .mockResolvedValueOnce(textRound('压缩上下文后已成功为您补充管理层摘要。'));

    const events: Array<{ type: string }> = [];
    const service = makeService(requestCompletion, [toolProfile]);

    const resOrg = await service.organize(
      { sessionId, profileId: toolProfile.id, templateId: DEFAULT_OUTPUT_TEMPLATE_ID, instruction: '' },
      { emit: (e) => events.push(e) },
    );
    expect(resOrg).toMatchObject({ ok: true });
    expect(events.some((e) => e.type === 'context_usage')).toBe(true);

    const organizeCall0 = requestCompletion.mock.calls[0]?.[1] as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const organizeSystem = organizeCall0.messages[0]?.content;

    // Follow-up chat turn
    const resChat1 = await service.chat({
      sessionId,
      profileId: toolProfile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '请确认首要阻断问题是什么',
    });
    expect(resChat1).toMatchObject({ ok: true });

    const chat1Body = requestCompletion.mock.calls[2]?.[1] as {
      messages: Array<{ role: string; content: unknown }>;
    };
    // 1. Prefix-stable system message identical between organize and follow-up chat!
    expect(chat1Body.messages[0]?.content).toBe(organizeSystem);
    // 2. True multi-turn hydration carries prior assistant reply in messages[]
    expect(JSON.stringify(chat1Body.messages)).toContain('初版报告已生成');
    // 3. Follow-up user turn does NOT re-attach base64 images or duplicate full timeline!
    const lastChat1User = chat1Body.messages.at(-1);
    expect(JSON.stringify(lastChat1User)).not.toContain('data:image/webp;base64,');
    expect(JSON.stringify(lastChat1User)).not.toContain('【时间交错走查剧本】');

    // Manual compaction via active main model
    const compactRes = await service.compactContext({
      sessionId,
      profileId: toolProfile.id,
      focusInstruction: '保留支付 500 证据',
    });
    expect(compactRes).toMatchObject({ ok: true });
    if (compactRes.ok) {
      expect(compactRes.compactedCount).toBeGreaterThanOrEqual(2);
      expect(compactRes.summary).toContain('聚焦支付 500 阻断问题');
      expect(compactRes.summary).toContain('blockId=issue_card-1');
    }

    const transcriptAfterCompact = await listAgentTranscript(storage, sessionId);
    expect(transcriptAfterCompact?.messages.some((m) => (m as { role: string }).role === 'compaction')).toBe(true);

    // Chat Turn 2 hits 400 context_overflow -> L3 automatically compacts & retries ONCE on same model
    const overflowEvents: Array<{ type: string }> = [];
    const resChat2 = await service.chat(
      {
        sessionId,
        profileId: toolProfile.id,
        templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
        instruction: '补一段管理层摘要',
      },
      { emit: (e) => overflowEvents.push(e) },
    );
    expect(resChat2).toMatchObject({ ok: true });
    expect(overflowEvents.some((e) => e.type === 'context_compacted')).toBe(true);
    const chatMessages = await listChatMessagesBySession(storage, sessionId);
    expect(chatMessages.at(-1)?.content).toBe('压缩上下文后已成功为您补充管理层摘要。');
  });
});
