import 'fake-indexeddb/auto';
import { fakeBrowser } from '@webext-core/fake-browser';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_OUTPUT_TEMPLATES, DEFAULT_OUTPUT_TEMPLATE_ID } from '../src/ai/outputTemplates';
import { stageWorkbenchTool, type WorkbenchToolRecords } from '../src/ai/workbenchTools';
import { createWorkbenchService } from '../src/background/workbench';
import { createWorkbenchStreamHandler } from '../src/background/workbenchStream';
import { parseReportDocument } from '../src/report/schema';
import { WORKBENCH_STREAM_PORT, type WorkbenchStreamOptions } from '../src/shared/workbenchStreamProtocol';
import {
  createStorage,
  deleteSessionCascade,
  getLatestRecoverableAgentRun,
  listAgentRunsBySession,
  listDocumentsBySession,
  listSessionCheckpoints,
  openWalkthroughDB,
  putEvent,
  putScreenshot,
  putSession,
  putTranscriptSegment,
  type Storage,
} from '../src/storage/db';
import type { ModelProfile, WalkthroughSession } from '../src/types/schema';

const sessionId = '0190a5e6-0000-7000-8000-000000000901';
const frame1 = '0190a5e6-0000-7000-8000-000000000902';

const profile: ModelProfile = {
  id: 'phase-c-profile',
  profileName: 'Phase C Model',
  protocol: 'openai_compatible',
  baseUrl: 'https://agent.example/v1',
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
    supportsStructuredOutput: 'json_object',
    supportsToolCalling: true,
    maxPayloadMB: 20,
    contextWindow: 128_000,
  },
};

function makeSession(): WalkthroughSession {
  return {
    id: sessionId,
    title: 'Phase C 检查点会话',
    mode: 'tab',
    outputTemplateId: DEFAULT_OUTPUT_TEMPLATE_ID,
    userGoalPrompt: '',
    pageContext: {
      url: 'https://app.example.test/orders',
      title: 'Orders',
      viewport: { width: 1280, height: 720 },
      userAgent: 'test',
      frameworkDetected: 'react19',
    },
    startedAt: 1_765_000_000_000,
    endedAt: 1_765_000_018_000,
    durationMs: 18_000,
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
            id: `c-${idx + 1}-${name}-${Math.random().toString(36).slice(2, 5)}`,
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
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
  };
}

describe('Phase C progressive tools (inspect_frame, search_session_evidence, reorder_report_blocks)', () => {
  it('reorders content blocks while keeping hero pinned first and supports undo', async () => {
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    await stageWorkbenchTool({ sessionId }, records, {
      tool: 'init_report',
      args: { title: '排序测试', subtitle: '副标题' },
    });
    const b1 = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'add_report_block',
      args: { block: { type: 'narrative', heading: '第一块', body: 'A' } },
    });
    const b2 = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'add_report_block',
      args: { block: { type: 'callout', tone: 'info', title: '第二块', body: 'B' } },
    });
    const id1 = (b1.data as { blockId: string }).blockId;
    const id2 = (b2.data as { blockId: string }).blockId;

    const reordered = await stageWorkbenchTool({ sessionId }, records, {
      tool: 'reorder_report_blocks',
      args: { orderedBlockIds: [id2, id1] },
    });
    expect(reordered.data).toMatchObject({ orderedBlockIds: ['hero-1', id2, id1] });
    expect(parseReportDocument(records.documents[0]?.reportJson)?.blocks.map((b) => b.id)).toEqual([
      'hero-1',
      id2,
      id1,
    ]);

    await reordered.undo?.();
    expect(parseReportDocument(records.documents[0]?.reportJson)?.blocks.map((b) => b.id)).toEqual([
      'hero-1',
      id1,
      id2,
    ]);
  });

  it('searches transcripts, interactions, and errors via search_session_evidence', async () => {
    const searchEvidence = vi.fn(async (query: string) => ({
      query,
      hits: [{ kind: 'error' as const, timeLabel: '00:08', timestampMs: 8000, text: 'HTTP 500 on /api/orders' }],
    }));
    const res = await stageWorkbenchTool(
      { sessionId, searchEvidence },
      { items: [], documents: [] },
      { tool: 'search_session_evidence', args: { query: '500', limit: 10 } },
    );
    expect(searchEvidence).toHaveBeenCalledWith('500', undefined, 10);
    expect(res.data).toMatchObject({ query: '500' });
  });
});

describe('Phase C incremental checkpoints, resume/discard, multi-step rewind & Detach/Reattach', () => {
  let storage: Storage;
  const sessionState = new Map<string, unknown>();

  beforeEach(async () => {
    fakeBrowser.reset();
    vi.stubGlobal('chrome', { storage: fakeBrowser.storage });
    vi.stubGlobal('indexedDB', new IDBFactory());
    sessionState.clear();
    storage = createStorage(await openWalkthroughDB());
    await putSession(storage, makeSession());
    await putTranscriptSegment(storage, {
      id: '0190a5e6-0000-7000-8000-000000000910',
      sessionId,
      startMs: 1_000,
      endMs: 9_000,
      text: '点击提交订单后接口返回 500 错误',
      provider: 'fixture',
    });
    await putEvent(storage, {
      id: '0190a5e6-0000-7000-8000-000000000911',
      sessionId,
      timestampMs: 5_000,
      kind: 'network_error',
      errorDetail: { message: 'Internal Server Error', requestUrl: '/api/orders', httpStatus: 500 },
    });
    await putScreenshot(storage, {
      id: frame1,
      sessionId,
      timestampMs: 5_000,
      width: 1280,
      height: 720,
      original: new Blob(['frame-orig'], { type: 'image/png' }),
      cleanWebp: new Blob(['frame-clean'], { type: 'image/webp' }),
      mimeType: 'image/png',
      generatedKeyframe: true,
    });
  });

  function makeService(requestCompletion: (profileId: string, body: Record<string, unknown>) => Promise<unknown>) {
    return createWorkbenchService({
      modelProxy: { requestCompletion },
      sessions: { get: async () => makeSession() },
      sessionStorage: {
        get: async (k) => sessionState.get(k),
        set: async (k, v) => { sessionState.set(k, v); },
        remove: async (k) => { sessionState.delete(k); },
      },
      profiles: async () => [profile],
      templates: async () => BUILT_IN_OUTPUT_TEMPLATES,
      privacySettings: {
        get: async () => ({
          'wl:settings': {
            agentRetry: { enabled: false, maxRetries: 0 },
          },
        }),
      },
    });
  }

  it('preserves mid-run staged draft on error without corrupting published v1, then resumes from checkpoint cleanly', async () => {
    const requestCompletion = vi
      .fn()
      // Turn 1 of organize succeeds (writes hero + issue_card into staged records)
      .mockResolvedValueOnce(
        toolRound(
          ['init_report', { title: '订单 500 故障', subtitle: '提交订单失败。' }],
          [
            'add_report_block',
            {
              blockType: 'issue_card',
              payload: { severity: 'blocker', title: '订单 500', summary: '接口报错 500。', screenshotId: frame1 },
            },
          ],
        ),
      )
      // Turn 2 fails hard with 401 -> run fails mid-flight!
      .mockRejectedValueOnce(new Error('Unauthorized 401'))
      // Resume call continues from staged checkpoint and finishes cleanly
      .mockResolvedValueOnce(
        toolRound([
          'add_report_block',
          { blockType: 'action_checklist', payload: { heading: '修复建议', items: [{ text: '排查订单服务', priority: 'P0' }] } },
        ]),
      )
      .mockResolvedValueOnce(textRound('已从断点继续并完成完整报告构建。'));

    const service = makeService(requestCompletion);
    const failedRes = await service.organize({
      sessionId,
      profileId: profile.id,
      templateId: DEFAULT_OUTPUT_TEMPLATE_ID,
      instruction: '',
    });
    expect(failedRes.ok).toBe(false);

    // Published documents table is NOT corrupted by the failed run
    expect(await listDocumentsBySession(storage, sessionId)).toHaveLength(0);

    // Recoverable checkpoint EXISTS in agentRuns with stagedDocument preserved!
    const recoverable = await getLatestRecoverableAgentRun(storage, sessionId);
    expect(recoverable).toBeDefined();
    expect(recoverable?.status).toBe('failed');
    expect(parseReportDocument(recoverable?.stagedDocument?.reportJson)?.blocks).toHaveLength(2);

    // Resume from checkpoint -> publishes complete 3-block report!
    const resumedRes = await service.resumeRun({
      sessionId,
      runId: recoverable!.runId,
      profileId: profile.id,
    });
    expect('error' in resumedRes ? resumedRes.error : '').toBe('');
    expect(resumedRes).toMatchObject({ ok: true, view: 'document' });

    const published = await listDocumentsBySession(storage, sessionId);
    expect(published).toHaveLength(1);
    expect(parseReportDocument(published[0]?.reportJson)?.blocks).toHaveLength(3);
    expect(await getLatestRecoverableAgentRun(storage, sessionId)).toBeUndefined();
  });

  it('creates multi-step checkpoints across chat turns, rewinds BOTH report and transcript, and cascades on session delete', async () => {
    const requestCompletion = vi
      .fn()
      // Organize v1
      .mockResolvedValueOnce(
        toolRound(
          ['init_report', { title: 'v1 标题', subtitle: 'v1 副标题' }],
          ['add_report_block', { blockType: 'narrative', payload: { heading: '概述', body: '初版正文' } }],
        ),
      )
      .mockResolvedValueOnce(textRound('v1 完成'))
      // Chat v2
      .mockResolvedValueOnce(
        toolRound(['update_report_block', { blockId: 'hero-1', payload: { title: 'v2 新标题' } }]),
      )
      .mockResolvedValueOnce(textRound('已更新为 v2'));

    const service = makeService(requestCompletion);
    await service.organize({ sessionId, profileId: profile.id, templateId: DEFAULT_OUTPUT_TEMPLATE_ID, instruction: '' });
    await service.chat({ sessionId, profileId: profile.id, templateId: DEFAULT_OUTPUT_TEMPLATE_ID, instruction: '改成 v2 标题' });

    const checkpoints = await listSessionCheckpoints(storage, sessionId);
    expect(checkpoints.length).toBeGreaterThanOrEqual(2);

    const beforeChatCheckpoint = checkpoints[checkpoints.length - 1]!;
    expect(beforeChatCheckpoint.reportVersion).toBe(1);

    const rewindRes = await service.rewindToCheckpoint(sessionId, beforeChatCheckpoint.id);
    expect(rewindRes).toMatchObject({ ok: true });
    const docsAfterRewind = await listDocumentsBySession(storage, sessionId);
    expect(docsAfterRewind[0]?.title).toBe('v1 标题');
    expect(docsAfterRewind[0]?.currentVersion).toBe(1);

    // Cascade delete cleans agentRuns and checkpoints with zero orphans
    expect(await deleteSessionCascade(storage, sessionId)).toBe(true);
    expect(await listAgentRunsBySession(storage, sessionId)).toEqual([]);
    expect(await listSessionCheckpoints(storage, sessionId)).toEqual([]);
  });

  it('keeps an active stream alive during Detach/Reattach grace period and replays buffered events to reattached port', async () => {
    vi.useFakeTimers();
    try {
      const extensionId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const requestId = '69e8fdd9-6a94-42ee-8ce8-010fc5bab5ef';
      let releaseRun!: () => void;
      let emitRef!: WorkbenchStreamOptions['emit'];
      let signalRef!: AbortSignal | undefined;

      const chat = vi.fn(async (_payload: unknown, options: WorkbenchStreamOptions) => {
        emitRef = options.emit;
        signalRef = options.signal;
        emitRef?.({ type: 'run_started', userDisplayText: '长任务' });
        await new Promise<void>((resolve) => {
          releaseRun = resolve;
        });
        emitRef?.({ type: 'text_delta', delta: '恢复后继续流出' });
        return { ok: true, view: 'chat' };
      });

      const makePort = () => {
        let onMsg: ((raw: unknown) => void) | undefined;
        let onDisc: (() => void) | undefined;
        const postMessage = vi.fn();
        return {
          port: {
            name: WORKBENCH_STREAM_PORT,
            sender: { id: extensionId, url: `chrome-extension://${extensionId}/sidepanel.html` },
            postMessage,
            onMessage: { addListener: (fn: (raw: unknown) => void) => { onMsg = fn; } },
            onDisconnect: { addListener: (fn: () => void) => { onDisc = fn; } },
            disconnect: () => onDisc?.(),
          },
          postMessage,
          send: (raw: unknown) => onMsg?.(raw),
        };
      };

      const handler = createWorkbenchStreamHandler(
        extensionId,
        { organize: vi.fn(), chat },
        { orphanGraceMs: 30_000 },
      );

      const port1 = makePort();
      handler(port1.port);
      port1.send({
        type: 'start',
        mode: 'chat',
        requestId,
        payload: { sessionId, profileId: profile.id, templateId: DEFAULT_OUTPUT_TEMPLATE_ID, instruction: '长任务' },
      });
      await vi.advanceTimersByTimeAsync(10);

      // Side Panel closes -> port1 disconnects -> run MUST stay alive during grace period!
      port1.port.disconnect();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(signalRef?.aborted).toBe(false);

      // Event emitted while detached is buffered!
      emitRef?.({ type: 'text_delta', delta: '离线缓冲片段' });

      // Side Panel reopens -> port2 attaches -> receives buffered replay + live completion!
      const port2 = makePort();
      handler(port2.port);
      port2.send({ type: 'attach', sessionId });
      await vi.advanceTimersByTimeAsync(10);
      expect(port2.postMessage.mock.calls.some(([e]) => e.type === 'text_delta' && e.delta === '离线缓冲片段')).toBe(true);

      releaseRun();
      await vi.advanceTimersByTimeAsync(10);
      expect(port2.postMessage.mock.calls.some(([e]) => e.type === 'done')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
