import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_AGENT_TURNS,
  runWorkbenchAgent,
  serializeAgentMessages,
  type WorkbenchAgentDeps,
  type WorkbenchAgentOutcome,
} from '../src/background/workbenchAgent';
import { createWorkbenchStreamFn, toPiModel } from '../src/ai/piModelAdapter';
import { toAgentTools } from '../src/ai/agentTools';
import type { WorkbenchToolCall, WorkbenchToolRecords } from '../src/ai/workbenchTools';
import { parseReportDocument } from '../src/report/schema';
import {
  createStorage,
  listAgentTranscript,
  openWalkthroughDB,
  saveAgentTranscript,
  type Storage,
} from '../src/storage/db';
import type { ModelProfile } from '../src/types/schema';
import type { WorkbenchStreamUpdate } from '../src/shared/workbenchStreamProtocol';

const sessionId = '0190a5e6-0000-7000-8000-000000000701';
const extraFrameId = '0190a5e6-0000-7000-8000-000000000705';

const profile: ModelProfile = {
  id: 'agent-profile',
  profileName: 'Agent',
  protocol: 'openai_compatible',
  baseUrl: 'https://agent.example/v1',
  modelId: 'agent-model',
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

function reply(message: Record<string, unknown>, finish = 'stop') {
  return { choices: [{ finish_reason: finish, message }] };
}

function toolCalls(...calls: Array<[name: string, args: Record<string, unknown>]>) {
  return reply(
    {
      role: 'assistant',
      content: null,
      tool_calls: calls.map(([name, args], index) => ({
        id: `c${index + 1}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      })),
    },
    'tool_calls',
  );
}

function plain(text: string) {
  return reply({ role: 'assistant', content: text });
}

interface Fixture {
  result: WorkbenchAgentOutcome;
  events: WorkbenchStreamUpdate[];
  records: WorkbenchToolRecords;
  requests: Array<Record<string, unknown>>;
  steer: (message: string) => boolean;
}

async function runFixture(
  replies: unknown[],
  options: {
    signal?: AbortSignal;
    requestExtraFrame?: WorkbenchAgentDeps['scope']['requestExtraFrame'];
    steerAfterTurn?: number;
    steerMessage?: string;
  } = {},
): Promise<Fixture> {
  const records: WorkbenchToolRecords = { items: [], documents: [] };
  const events: WorkbenchStreamUpdate[] = [];
  const requests: Array<Record<string, unknown>> = [];
  const queue = [...replies];
  const request = vi.fn(async (_profile: ModelProfile, body: Record<string, unknown>) => {
    requests.push(body);
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next ?? reply({ role: 'assistant', content: '' });
  });
  const streamFn = createWorkbenchStreamFn({ request });
  const model = toPiModel(profile);
  const handle = runWorkbenchAgent(
    {
      profile,
      model,
      streamFn,
      scope: { sessionId, requestExtraFrame: options.requestExtraFrame },
      records,
      systemPrompt: '你是整理助手',
      emit: (event) => events.push(event),
      onTurnEnd: (turn) => {
        if (options.steerAfterTurn === turn) handle.steer(options.steerMessage ?? '只保留阻断问题');
      },
      sanitize: (call: WorkbenchToolCall) => call,
      signal: options.signal,
    },
    '整理',
  );
  const result = await handle.done;
  return { result, events, records, requests, steer: handle.steer };
}

describe('runWorkbenchAgent', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('runs a multi-round agent that initializes a report, inspects an extra frame, adds blocks, then reports in prose', async () => {
    const requestExtraFrame = vi.fn(async () => ({
      screenshotId: extraFrameId,
      image: { data: 'AAAA', mimeType: 'image/webp' },
    }));
    const { result, events, records, requests } = await runFixture(
      [
        toolCalls(
          ['init_report', { title: '提交故障诊断', subtitle: '点击提交无响应。', meta: [] }],
          ['request_extra_frame', { timestampMs: 18_000 }],
        ),
        toolCalls([
          'add_report_block',
          {
            block: {
              type: 'callout',
              tone: 'warning',
              title: '核心结论',
              body: '接口未响应。',
            },
          },
        ]),
        plain('已为您生成精炼报告。'),
      ],
      { requestExtraFrame },
    );
    expect(result).toMatchObject({ stopReason: 'stop', turns: 3, finalText: '已为您生成精炼报告。' });
    expect(result.errorMessage).toBeUndefined();
    expect(
      events.filter((e) => e.type === 'tool_start').map((e) => (e as { tool: string }).tool),
    ).toEqual(['init_report', 'request_extra_frame', 'add_report_block']);
    expect(events.filter((e) => e.type === 'tool_done')).toHaveLength(3);
    expect(
      events
        .filter((e) => e.type === 'tool_done')
        .every((e) => typeof (e as { durationMs?: number }).durationMs === 'number'),
    ).toBe(true);
    expect(events.filter((e) => e.type === 'subturn_start')).toHaveLength(3);
    expect(
      events
        .filter((e) => e.type === 'subturn_end')
        .map((e) => (e as { hasToolCalls: boolean }).hasToolCalls),
    ).toEqual([true, true, false]);
    expect(events.filter((e) => e.type === 'records_changed')).toHaveLength(2);
    const report = parseReportDocument(records.documents[0]?.reportJson);
    expect(report?.blocks).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'agent_end', stopReason: 'stop' });
    expect(JSON.stringify(requests[1])).toContain('"role":"tool"');
    expect(JSON.stringify(requests[1])).toContain('data:image/webp;base64,AAAA');
    expect(JSON.stringify(requests[0])).toContain('init_report');
  });

  it('never throws the legacy JSON error whether the final turn is prose or a tool call', async () => {
    const prose = await runFixture([plain('随便说点什么')]);
    const tool = await runFixture([
      toolCalls(['init_report', { title: 'x', subtitle: 'y', meta: [] }]),
      plain('好'),
    ]);
    for (const run of [prose, tool]) {
      expect(run.result.errorMessage ?? '').not.toMatch(/JSON/);
      expect(JSON.stringify(run.events)).not.toMatch(/没有可用内容|JSON 无效|JSON 不完整/);
    }
    expect(prose.result.finalText).toBe('随便说点什么');
  });

  it('emits reasoning and text deltas as the stream progresses', async () => {
    const sse = new Response(
      [
        'data: {"choices":[{"delta":{"reasoning_content":"先看转写"}}]}',
        'data: {"choices":[{"delta":{"content":"好的"}}]}',
        'data: {"choices":[{"delta":{"content":"，开始"},"finish_reason":"stop"}]}',
        'data: [DONE]',
        '',
        '',
      ].join('\n\n'),
      { headers: { 'content-type': 'text/event-stream' } },
    );
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    const events: WorkbenchStreamUpdate[] = [];
    const streamFn = createWorkbenchStreamFn({ request: vi.fn(), stream: async () => sse });
    const handle = runWorkbenchAgent(
      {
        profile,
        model: toPiModel(profile),
        streamFn,
        scope: { sessionId },
        records,
        systemPrompt: 'sys',
        emit: (e) => events.push(e),
        sanitize: (c) => c,
      },
      'hi',
    );
    await handle.done;
    expect(
      events
        .filter((e) => e.type === 'reasoning_delta')
        .map((e) => (e as { delta: string }).delta)
        .join(''),
    ).toBe('先看转写');
    expect(
      events
        .filter((e) => e.type === 'text_delta')
        .map((e) => (e as { delta: string }).delta)
        .join(''),
    ).toBe('好的，开始');
  });

  it('aborts without committing staged writes and ignores a late tool result', async () => {
    const controller = new AbortController();
    const extra = vi.fn(async () => {
      controller.abort();
      return { screenshotId: extraFrameId };
    });
    const { result, records } = await runFixture(
      [
        toolCalls(
          ['request_extra_frame', { timestampMs: 1 }],
          ['init_report', { title: 'late', subtitle: 'ignored', meta: [] }],
        ),
      ],
      { signal: controller.signal, requestExtraFrame: extra },
    );
    expect(result.stopReason).toBe('aborted');
    expect(records.documents).toHaveLength(0);
    expect(extra).toHaveBeenCalledTimes(1);
  });

  it('injects a steering message that the next request carries as a user turn', async () => {
    const { requests } = await runFixture(
      [
        toolCalls(['init_report', { title: 'a', subtitle: 'b', meta: [] }]),
        plain('ok'),
      ],
      { steerAfterTurn: 1, steerMessage: '只保留阻断问题' },
    );
    expect(JSON.stringify(requests[1])).toContain('只保留阻断问题');
    expect((requests[1]!.messages as Array<{ role: string }>).some((m) => m.role === 'user')).toBe(
      true,
    );
  });

  it('stops after MAX_AGENT_TURNS tool rounds instead of looping forever', async () => {
    const replies = [
      toolCalls(['init_report', { title: 'Loop', subtitle: 'Cap test', meta: [] }]),
      ...Array.from({ length: MAX_AGENT_TURNS + 2 }, (_, i) =>
        toolCalls([
          'add_report_block',
          { block: { type: 'callout', tone: 'info', title: `Block ${i}`, body: 'content' } },
        ]),
      ),
    ];
    const { result, records, requests } = await runFixture(replies);
    expect(result.turns).toBe(MAX_AGENT_TURNS);
    expect(result.capped).toBe(true);
    expect(result.stopReason).not.toBe('aborted');
    // Graceful wrap-up injects wrap-up reminder at turn MAX_AGENT_TURNS - 1 and blocks new writes on the final turn
    expect(JSON.stringify(requests.at(-1))).toContain('已接近单轮步数上限');
    expect(parseReportDocument(records.documents[0]?.reportJson)?.blocks).toHaveLength(
      MAX_AGENT_TURNS - 1,
    );
  });

  it('surfaces an upstream error on the final turn as errorMessage without throwing', async () => {
    const { result, records } = await runFixture([
      toolCalls(['init_report', { title: 'doomed', subtitle: 'sub', meta: [] }]),
      new Error('upstream failed'),
    ]);
    expect(result.stopReason).toBe('error');
    expect(result.errorMessage).toContain('upstream failed');
    expect(records.documents).toHaveLength(1);
    expect(result.finalText).toBe('');
  });
});

describe('agent transcript persistence', () => {
  let storage: Storage;
  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    storage = createStorage(await openWalkthroughDB());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips the agent transcript through IndexedDB keyed by session', async () => {
    const records: WorkbenchToolRecords = { items: [], documents: [] };
    const handle = runWorkbenchAgent(
      {
        profile,
        model: toPiModel(profile),
        streamFn: createWorkbenchStreamFn({ request: async () => plain('hi') }),
        scope: { sessionId },
        records,
        systemPrompt: 'sys',
        emit: () => undefined,
        sanitize: (c) => c,
      },
      'hello',
    );
    await handle.done;
    const messages = serializeAgentMessages(sessionId, handle.messages());
    expect(messages.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant']);
    await saveAgentTranscript(storage, messages);
    const loaded = await listAgentTranscript(storage, sessionId);
    expect(loaded?.sessionId).toBe(sessionId);
    expect(loaded?.messages).toHaveLength(3);
    expect(
      await listAgentTranscript(storage, '0190a5e6-0000-7000-8000-0000000007ff'),
    ).toBeUndefined();
    await saveAgentTranscript(storage, { ...messages, messages: messages.messages.slice(0, 1) });
    expect((await listAgentTranscript(storage, sessionId))?.messages).toHaveLength(1);
  });

  it('exposes the exact 10 V4 report tools to the agent through toAgentTools', () => {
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
  });
});
