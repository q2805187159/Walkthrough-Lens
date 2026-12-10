import { describe, expect, it } from 'vitest';
import {
  buildTranscriptModel,
  entryText,
  extractCleanUserDisplay,
  groupTranscriptEntries,
  isIntermediateFillerText,
  materialSummary,
  toolCardText,
  toolCardTimestamp,
  type ToolProgressLike,
} from '../entrypoints/sidepanel/components/agentTranscriptModel';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const toolCall = (id: string, name: string, args: Record<string, unknown>) => ({
  type: 'toolCall' as const,
  id,
  name,
  arguments: args,
});

const assistant = (content: Array<Record<string, unknown>>) => ({
  role: 'assistant' as const,
  content: content as never,
  api: 'walkthrough-openai_compatible' as const,
  provider: 'walkthrough' as const,
  model: 'm',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'stop' as const,
  timestamp: 1,
});

const toolResult = (toolCallId: string, toolName: string, text: string) => ({
  role: 'toolResult' as const,
  toolCallId,
  toolName,
  content: [{ type: 'text' as const, text }],
  isError: false,
  timestamp: 2,
});

describe('buildTranscriptModel', () => {
  it('shows tool calls as they stream and merges them into the persisted transcript by ID', () => {
    const started: ToolProgressLike = {
      id: 'c1',
      name: 'init_report',
      done: false,
      args: { title: '结账报告' },
    };
    const live = { text: '已生成报告', reasoning: '想一想', active: true };
    const streaming = buildTranscriptModel([], [started], live);
    expect(streaming.entries.map((entry) => entry.kind)).toEqual(['thinking', 'tool', 'assistant']);
    expect(streaming.entries[1]).toMatchObject({ kind: 'tool', pending: true });

    const finished = { ...started, done: true, durationMs: 120 };
    const persisted = buildTranscriptModel(
      [
        assistant([toolCall('c1', 'init_report', { title: '结账报告' })]),
        toolResult('c1', 'init_report', '{"heroBlockId":"hero-1"}'),
      ],
      [finished],
    );
    expect(persisted.entries).toEqual([
      expect.objectContaining({
        toolCallId: 'c1',
        pending: false,
        durationMs: 120,
        jumpTab: 'report',
      }),
    ]);
  });

  it('marks unfinished calls as interrupted when their request is aborted', () => {
    const started: ToolProgressLike = {
      id: 'c1',
      name: 'add_report_block',
      done: false,
      args: { block: { type: 'callout' } },
    };
    const { entries } = buildTranscriptModel([], [started], {
      text: '',
      reasoning: '',
      active: false,
      stopReason: 'aborted',
    });
    expect(entries[0]).toMatchObject({ kind: 'tool', pending: false, aborted: true });
  });

  it('renders in time order: user, collapsible thinking, tool cards, then the streamed reply', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: '整理成带截图的测试规格', timestamp: 0 },
      assistant([
        { type: 'thinking', thinking: '先看转写…' },
        toolCall('c1', 'add_report_block', { block: { type: 'step_timeline' } }),
      ]),
      toolResult('c1', 'add_report_block', '{"blockId":"step_timeline-1"}'),
      assistant([{ type: 'text', text: '已生成完整报告。' }]),
    ];
    const model = buildTranscriptModel(messages, []);
    expect(model.entries.map((entry) => entry.kind)).toEqual([
      'user',
      'thinking',
      'tool',
      'assistant',
    ]);
    const thinking = model.entries[1]!;
    expect(thinking.kind === 'thinking' && thinking.text).toBe('先看转写…');
    const tool = model.entries[2]!;
    expect(tool.kind === 'tool' && tool.label).toBe('添加报告模块');
    expect(tool.kind === 'tool' && toolCardText(tool.name, tool.args, tool.pending, tool.error)).toBe(
      '已添加「核心操作时间线」',
    );
    expect(tool.kind === 'tool' && tool.pending).toBe(false);
    const reply = model.entries[3]!;
    expect(reply.kind === 'assistant' && reply.text).toBe('已生成完整报告。');
  });

  it('auto-collapses settled tool sequences while keeping active streaming tools expanded', () => {
    const entries = buildTranscriptModel(
      [
        assistant([
          toolCall('c1', 'get_session_evidence', {}),
          toolCall('c2', 'init_report', { title: '报告' }),
        ]),
        toolResult('c1', 'get_session_evidence', '{}'),
        toolResult('c2', 'init_report', '{}'),
      ],
      [],
      { text: '', reasoning: '', active: false },
    ).entries;

    const collapsed = groupTranscriptEntries(entries, false);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]).toMatchObject({ kind: 'execution_trace', active: false });

    const activeEntries = buildTranscriptModel(
      [],
      [{ id: 'c3', name: 'get_session_evidence', done: false, args: {} }],
      { text: '', reasoning: '', active: true },
    ).entries;
    const expanded = groupTranscriptEntries(activeEntries, true);
    expect(expanded).toHaveLength(1);
    expect(expanded[0]).toMatchObject({ kind: 'execution_trace', active: true });
  });

  it('humanizes failed tool results without exposing Zod stacks or UUIDs', () => {
    const failed = {
      role: 'toolResult' as const,
      toolCallId: 'c9',
      toolName: 'add_report_block',
      content: [{ type: 'text' as const, text: 'ZodError: invalid_type at block.steps[0]' }],
      isError: true,
      timestamp: 2,
    };
    const model = buildTranscriptModel(
      [
        { role: 'user', content: 'go', timestamp: 0 },
        assistant([toolCall('c9', 'add_report_block', {})]),
        failed,
      ],
      [],
    );
    const tool = model.entries[1]!;
    expect(tool.kind === 'tool' && tool.error).toBe('参数格式不完整，Agent 正在自动重试');
  });

  it('extracts clean user intent from wrapped internal prompts', () => {
    expect(
      extractCleanUserDisplay('会话页面：Checkout\n\n用户要求：把第 2 步合并\n\n语音转写：\n[00:01]'),
    ).toBe('把第 2 步合并');
  });

  it('does not duplicate the streamed reply once the transcript already holds it', () => {
    const final = assistant([{ type: 'text', text: '已生成结账诊断报告。' }]);
    const model = buildTranscriptModel([{ role: 'user', content: 'go', timestamp: 0 }, final], [], {
      text: '已生成结账',
      reasoning: '',
    });
    expect(model.entries.filter((entry) => entry.kind === 'assistant')).toHaveLength(1);
    expect(model.entries.at(-1)!.kind === 'assistant' && entryText(model.entries.at(-1)!)).toBe(
      '已生成结账诊断报告。',
    );
  });

  it('maps legacy chat messages when no agent transcript exists', () => {
    const sessionId = '0190a5e6-0000-7000-8000-000000000701';
    const model = buildTranscriptModel([], [], {
      text: '',
      reasoning: '',
      legacy: [
        { id: '1', sessionId, role: 'user', content: '旧问题', createdAt: 0 },
        { id: '2', sessionId, role: 'assistant', content: '旧回答', createdAt: 1 },
      ],
    });
    expect(model.entries.map((entry) => [entry.kind, entryText(entry)])).toEqual([
      ['user', '旧问题'],
      ['assistant', '旧回答'],
    ]);
  });

  it('eliminates "..." filler bubbles, merges multi-subturn thinking+6 tools into ONE execution_trace, and prevents duplicate conclusions (screenshot #2 repro)', () => {
    const messages: AgentMessage[] = [
      {
        role: 'user',
        content: '会话页面：DataCenter\n\n【用户指令】\n生成「智能识别」报告',
        timestamp: 1,
      },
      assistant([
        { type: 'thinking', thinking: '先读取素材与初始化封面' },
        { type: 'text', text: '...' },
        toolCall('t1', 'get_session_evidence', {}),
        toolCall('t2', 'init_report', { title: '数据中心走查' }),
      ]),
      toolResult('t1', 'get_session_evidence', '{}'),
      toolResult('t2', 'init_report', '{}'),
      assistant([
        { type: 'thinking', thinking: '添加路径与时间线' },
        { type: 'text', text: '好的，正在构建模块' },
        toolCall('t3', 'add_report_block', { blockType: 'visual_flow', payload: {} }),
        toolCall('t4', 'add_report_block', { blockType: 'step_timeline', payload: {} }),
      ]),
      toolResult('t3', 'add_report_block', '{}'),
      toolResult('t4', 'add_report_block', '{}'),
      assistant([
        { type: 'thinking', thinking: '补充问题与清单' },
        { type: 'text', text: '...' },
        toolCall('t5', 'add_report_block', { blockType: 'issue_card', payload: {} }),
        toolCall('t6', 'add_report_block', { blockType: 'action_checklist', payload: {} }),
      ]),
      toolResult('t5', 'add_report_block', '{}'),
      toolResult('t6', 'add_report_block', '{}'),
      assistant([
        { type: 'thinking', thinking: '整理最终总结' },
        { type: 'text', text: '报告已生成完毕，已包含全局操作路径、复现步骤与修复清单。' },
      ]),
    ];

    // Even if stale inactive live stream still holds concatenated text, Defense 3 drops it
    const model = buildTranscriptModel(messages, [], {
      text: '......报告已生成完毕，已包含全局操作路径、复现步骤与修复清单。',
      reasoning: '整理最终总结',
      active: false,
    });

    const assistants = model.entries.filter((e) => e.kind === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(entryText(assistants[0]!)).toBe('报告已生成完毕，已包含全局操作路径、复现步骤与修复清单。');
    expect(assistants.some((a) => entryText(a) === '...')).toBe(false);

    const grouped = groupTranscriptEntries(model.entries, false);
    expect(grouped.map((g) => g.kind)).toEqual(['user', 'execution_trace', 'assistant']);
    const trace = grouped[1]!;
    expect(trace.kind).toBe('execution_trace');
    if (trace.kind === 'execution_trace') {
      const toolSteps = trace.steps.filter((s) => s.kind === 'tool');
      const thinkingSteps = trace.steps.filter((s) => s.kind === 'thinking');
      expect(toolSteps).toHaveLength(6);
      expect(thinkingSteps.length).toBeGreaterThanOrEqual(4);
      expect(trace.active).toBe(false);
    }
  });

  it('filters intermediate filler text cleanly with isIntermediateFillerText', () => {
    expect(isIntermediateFillerText('...', false)).toBe(true);
    expect(isIntermediateFillerText('…… 。', false)).toBe(true);
    expect(isIntermediateFillerText('好的，我先分析一下', true)).toBe(true);
    expect(isIntermediateFillerText('报告已生成完毕', false)).toBe(false);
  });

  it('preserves multiline Shift+Enter user instructions after 【用户指令】 delimiter', () => {
    const wrapped = [
      '会话页面：Checkout (https://example.test)',
      '【用户指令】\n第一行：请重点排查 500 报错\n第二行：附上复现步骤与定位器',
    ].join('\n\n');
    expect(extractCleanUserDisplay(wrapped)).toBe(
      '第一行：请重点排查 500 报错\n第二行：附上复现步骤与定位器',
    );
  });

  it('renders optimistic user bubble immediately during live streaming and marks aborted trace amber', () => {
    const streaming = buildTranscriptModel([], [], {
      text: '正在整理最终结论',
      reasoning: '',
      active: true,
      liveRun: {
        requestId: 'req-1',
        userDisplayText: '生成「智能识别」报告',
        startedAt: 1000,
        active: true,
        canSteer: true,
        message: '正在添加模块',
        steps: [
          { id: 'th-1', kind: 'thinking', text: '分析画面', startedAt: 1000 },
          { id: 'c1', kind: 'tool', toolName: 'init_report', args: { title: '测试' }, startedAt: 1100, done: false },
        ],
        currentTurnText: '正在整理最终结论',
        steers: [],
      },
    });
    const groupedLive = groupTranscriptEntries(streaming.entries, true, '正在添加模块');
    expect(groupedLive.map((g) => g.kind)).toEqual(['user', 'execution_trace', 'assistant']);
    expect(groupedLive[0]).toMatchObject({ kind: 'user', text: '生成「智能识别」报告' });
    expect(groupedLive[1]).toMatchObject({ kind: 'execution_trace', active: true, aborted: false });

    const abortedModel = buildTranscriptModel([], [], {
      text: '',
      reasoning: '',
      active: false,
      stopReason: 'aborted',
      liveRun: {
        requestId: 'req-1',
        userDisplayText: '生成「智能识别」报告',
        startedAt: 1000,
        endedAt: 2000,
        active: false,
        canSteer: false,
        message: '已停止生成',
        steps: [
          { id: 'c1', kind: 'tool', toolName: 'add_report_block', args: { blockType: 'visual_flow' }, startedAt: 1100, done: false, aborted: true },
        ],
        currentTurnText: '',
        steers: [],
        stopReason: 'aborted',
      },
    });
    const groupedAborted = groupTranscriptEntries(abortedModel.entries, false);
    expect(groupedAborted[1]).toMatchObject({ kind: 'execution_trace', active: false, aborted: true, hasError: false });
  });

  it('renders persisted CompactionSummaryMessage entries as collapsible compaction dividers', () => {
    const messages = [
      { role: 'user' as const, content: '第一轮问题', timestamp: 1 },
      {
        role: 'compaction' as const,
        id: 'cmp-1',
        summary: '## 用户核心目标与偏好\n保留支付 500 细节',
        beforeTokens: 20_000,
        afterTokens: 2_400,
        compactedCount: 6,
        mode: 'manual' as const,
        focusInstruction: '保留报错',
        timestamp: 2,
      },
      { role: 'user' as const, content: '第二轮追问', timestamp: 3 },
    ];
    const model = buildTranscriptModel(messages, []);
    const grouped = groupTranscriptEntries(model.entries, false);
    expect(grouped.map((g) => g.kind)).toEqual(['user', 'compaction', 'user']);
    expect(grouped[1]).toMatchObject({
      kind: 'compaction',
      compactedCount: 6,
      mode: 'manual',
      focusInstruction: '保留报错',
    });
  });
});

describe('toolCardText', () => {
  it('describes all 6 V2 tools cleanly in Chinese with MM:SS timestamps', () => {
    expect(toolCardText('get_session_evidence', { fromMs: 0, toMs: 18_000 }, true)).toBe(
      '正在分析录屏语音与页面线索',
    );
    expect(toolCardText('get_session_evidence', { fromMs: 0, toMs: 18_000 }, false)).toBe(
      '已读取录屏素材',
    );
    expect(toolCardText('init_report', { title: 'SOP 指南' }, false)).toBe(
      '已创建报告：《SOP 指南》',
    );
    expect(
      toolCardText('add_report_block', { block: { type: 'step_timeline' } }, false),
    ).toBe('已添加「核心操作时间线」');
    expect(toolCardText('update_report_block', { blockId: 'b1' }, false)).toBe('已更新报告模块');
    expect(toolCardText('remove_report_block', { blockId: 'b1' }, false)).toBe('已精简冗余模块');

    const tool: ToolProgressLike = {
      id: 'f1',
      name: 'request_extra_frame',
      args: { timestampMs: 18_000 },
      done: true,
    };
    expect(toolCardTimestamp(tool)).toBe(18_000);
    expect(toolCardText('request_extra_frame', { timestampMs: 18_000 }, false)).toBe(
      '已补抽 00:18 高清画面',
    );
    expect(toolCardText('request_extra_frame', { timestampMs: 18_000 }, true)).toBe(
      '正在补抽 00:18 高清画面',
    );
  });
});

describe('materialSummary', () => {
  it('summarizes prepared materials in concise V2 pill form', () => {
    expect(
      materialSummary({ durationMs: 18_000, transcripts: 3, frames: 6, events: 4, transcribed: true }),
    ).toBe('✓ 18 秒录屏已就绪 · 已识别语音与关键画面');
    expect(
      materialSummary({ durationMs: 18_000, transcripts: 0, frames: 6, events: 0, transcribed: false }),
    ).toBe('✓ 18 秒录屏已就绪 · 已截取 6 张关键画面');
  });
});
