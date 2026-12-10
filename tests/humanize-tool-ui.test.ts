import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  formatDurationMmSs,
  formatShortDuration,
  humanizeError,
  humanizeToolAction,
  sanitizeUserFacingText,
} from '../src/shared/humanizeToolUi';
import {
  buildTranscriptModel,
  groupTranscriptEntries,
} from '../entrypoints/sidepanel/components/agentTranscriptModel';
import { ToolCallCard } from '../entrypoints/sidepanel/components/ToolCallCard';
import { AgentTranscript } from '../entrypoints/sidepanel/components/AgentTranscript';
import { WorkbenchHeader } from '../entrypoints/sidepanel/components/WorkbenchHeader';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const UUID = '0190a5e6-0000-7000-8000-000000000999';
const ENGLISH_TOOL_NAMES = [
  'get_session_evidence',
  'get_session_telemetry',
  'init_report',
  'add_report_block',
  'update_report_block',
  'remove_report_block',
  'request_extra_frame',
  'create_item',
  'append_document_section',
];

const assistant = (content: Array<Record<string, unknown>>): AgentMessage => ({
  role: 'assistant',
  content: content as never,
  api: 'walkthrough-openai_compatible',
  provider: 'walkthrough',
  model: 'm',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'stop',
  timestamp: 1,
});

const toolResult = (toolCallId: string, toolName: string, text: string, isError = false): AgentMessage => ({
  role: 'toolResult',
  toolCallId,
  toolName,
  content: [{ type: 'text', text }],
  isError,
  timestamp: 2,
});

describe('humanizeToolUi', () => {
  it('formats timestamps strictly as MM:SS without raw ms suffixes', () => {
    expect(formatDurationMmSs(0)).toBe('00:00');
    expect(formatDurationMmSs(12_000)).toBe('00:12');
    expect(formatDurationMmSs(75_400)).toBe('01:15');
    expect(formatDurationMmSs(-500)).toBe('00:00');
  });

  it('maps all 6 V2 tools to exact Chinese copy and Lucide icons with zero raw tool names or ms', () => {
    expect(humanizeToolAction('get_session_evidence', { fromMs: 0, toMs: 18_000 }, true)).toEqual({
      icon: 'FileSearch',
      label: '读取录屏素材',
      text: '正在分析录屏语音与页面线索',
    });
    expect(humanizeToolAction('get_session_evidence', { fromMs: 0, toMs: 18_000 }, false)).toEqual({
      icon: 'FileSearch',
      label: '读取录屏素材',
      text: '已读取录屏素材',
    });
    expect(humanizeToolAction('init_report', { title: '结账诊断' }, false)).toEqual({
      icon: 'LayoutTemplate',
      label: '搭建报告封面',
      text: '已创建报告：《结账诊断》',
    });
    expect(
      humanizeToolAction('add_report_block', { block: { type: 'step_timeline' } }, false),
    ).toEqual({
      icon: 'Blocks',
      label: '添加报告模块',
      text: '已添加「核心操作时间线」',
    });
    expect(
      humanizeToolAction('add_report_block', { block: { type: 'issue_card' } }, false),
    ).toEqual({
      icon: 'Blocks',
      label: '添加报告模块',
      text: '已添加「问题诊断卡片」',
    });
    expect(
      humanizeToolAction('add_report_block', { block: { type: 'action_checklist' } }, false),
    ).toEqual({
      icon: 'Blocks',
      label: '添加报告模块',
      text: '已添加「行动建议清单」',
    });
    expect(humanizeToolAction('update_report_block', { blockId: 'issue-1' }, false)).toEqual({
      icon: 'PencilLine',
      label: '更新报告模块',
      text: '已更新报告模块',
    });
    expect(humanizeToolAction('remove_report_block', { blockId: 'callout-1' }, false)).toEqual({
      icon: 'Trash2',
      label: '精简报告模块',
      text: '已精简冗余模块',
    });
    expect(humanizeToolAction('request_extra_frame', { timestampMs: 12_000 }, false)).toEqual({
      icon: 'Camera',
      label: '补抽高清画面',
      text: '已补抽 00:12 高清画面',
    });
    expect(
      humanizeToolAction('add_report_block', { blockType: 'visual_flow', payload: {} }, false),
    ).toEqual({
      icon: 'Blocks',
      label: '添加报告模块',
      text: '已添加「全局操作路径」',
    });
    expect(humanizeToolAction('get_current_report', {}, false)).toEqual({
      icon: 'FileSearch',
      label: '查看当前报告',
      text: '已读取当前报告结构',
    });
  });

  it('humanizes raw Zod/JSON/UUID errors into short friendly Chinese hints (<= 25 chars)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const zodErr = humanizeError(
        `ZodError: [{"code":"invalid_type","path":["block","steps",0],"message":"Required"}] ${UUID}`,
      );
      expect(zodErr.length).toBeLessThanOrEqual(25);
      expect(zodErr).not.toContain('Zod');
      expect(zodErr).not.toContain(UUID);
      expect(zodErr).not.toContain('{');

      const authErr = humanizeError('HTTP 401 Unauthorized: Invalid API key provided');
      expect(authErr.length).toBeLessThanOrEqual(25);
      expect(authErr).not.toContain('401');

      const cleaned = sanitizeUserFacingText(`会话 ${UUID} 耗时 0-18000ms 完成`);
      expect(cleaned).not.toContain(UUID);
      expect(cleaned).not.toMatch(/\d+ms/);

      const markdownTable = '| 步骤 | 预期 |\n| --- | --- |\n| 重试 | 保留信息 |';
      expect(sanitizeUserFacingText(markdownTable)).toBe(markdownTable);

      expect(formatShortDuration(18_000)).toBe('18 秒');
      expect(formatShortDuration(120_000)).toBe('2 分钟');
      expect(formatShortDuration(135_000)).toBe('2 分 15 秒');

      expect(humanizeError('')).toBe('操作未能完成，请重试');
      expect(humanizeError('aborted by user')).toBe('已停止本次生成');
      expect(humanizeError('HTTP 429 rate limit exceeded')).toBe('请求过于频繁，请稍后重试');
      expect(humanizeError('Failed to fetch: network timeout')).toBe('网络连接超时，请稍后重试');
      expect(humanizeError('max_tokens reached')).toBe('输出达到长度上限，请重试');
      expect(humanizeError('请先调用 init_report')).toBe('正在补全报告结构，请稍候');
      expect(humanizeError('HTTP 502 internal server error')).toBe('模型服务暂时不可用，请重试');
      expect(humanizeError('自定义短提示')).toBe('自定义短提示');

      expect(humanizeToolAction('init_report', {}, true).text).toBe('正在搭建报告封面与结构');
      expect(humanizeToolAction('add_report_block', {}, true).text).toBe('正在添加报告模块');
      expect(humanizeToolAction('update_report_block', {}, true).text).toBe('正在更新报告模块');
      expect(humanizeToolAction('remove_report_block', {}, true).text).toBe('正在精简冗余模块');
      expect(humanizeToolAction('request_extra_frame', { timestampMs: 5_000 }, true).text).toBe('正在补抽 00:05 高清画面');
      expect(humanizeToolAction('unknown_tool', {}, false, 'HTTP 401').text).toBe('模型密钥无效，请核对配置');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('V2 UI components enforce zero English tool names, UUIDs, or raw ms strings', () => {
  it('renders ToolCallCard with Lucide icon and Chinese text and NEVER renders raw English function names or ms', () => {
    const html = renderToStaticMarkup(
      createElement(ToolCallCard, {
        tool: {
          kind: 'tool',
          key: 'tool-1',
          toolCallId: UUID,
          name: 'get_session_evidence',
          label: '读取录屏素材',
          args: { fromMs: 0, toMs: 18_000, sessionId: UUID },
          pending: false,
          aborted: false,
          durationMs: 420,
        },
      }),
    );

    expect(html).toContain('已读取录屏素材');
    for (const forbidden of ENGLISH_TOOL_NAMES) {
      expect(html).not.toContain(forbidden);
    }
    expect(html).not.toContain(UUID);
    expect(html).not.toMatch(/\b0[–-]18000ms\b/);
    expect(html).not.toContain('class="tool-name"');
  });

  it('auto-collapses consecutive completed tool calls into a single clean summary pill after the turn completes', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: `会话页面：Checkout\n\n用户要求：生成故障报告\n\n语音转写：\n[00:01–00:05] 报错了`, timestamp: 1 },
      assistant([
        { type: 'toolCall', id: 't1', name: 'get_session_evidence', arguments: {} },
        { type: 'toolCall', id: 't2', name: 'init_report', arguments: { title: '故障报告', subtitle: '总结' } },
        { type: 'toolCall', id: 't3', name: 'add_report_block', arguments: { block: { type: 'callout', tone: 'info', title: '结论', body: '内容' } } },
      ]),
      toolResult('t1', 'get_session_evidence', '{}'),
      toolResult('t2', 'init_report', '{}'),
      toolResult('t3', 'add_report_block', '{}'),
      assistant([{ type: 'text', text: '报告已生成，点击下方按钮即可预览。' }]),
    ];

    const { entries } = buildTranscriptModel(messages, [], { text: '', reasoning: '', active: false });
    const grouped = groupTranscriptEntries(entries, false);
    expect(
      grouped.some(
        (g) => g.kind === 'execution_trace' && g.steps.filter((s) => s.kind === 'tool').length === 3,
      ),
    ).toBe(true);

    const html = renderToStaticMarkup(
      createElement(AgentTranscript, {
        messages,
        tools: [],
        live: { text: '', reasoning: '', active: false },
        legacy: [],
      }),
    );

    expect(html).toContain('已完成 3 步构建');
    expect(html).toContain('生成故障报告');
    // Internal prompt metadata must not leak into user bubble
    expect(html).not.toContain('会话页面：Checkout');
    for (const forbidden of ENGLISH_TOOL_NAMES) {
      expect(html).not.toContain(forbidden);
    }
  });

  it('renders WorkbenchHeader with exactly 2 main views (Agent 对话 | 报告预览) and Film/Download/Settings icons', () => {
    const html = renderToStaticMarkup(
      createElement(WorkbenchHeader, {
        sessionId: UUID,
        title: '结账走查',
        view: 'chat',
        agentRunning: false,
        hasNewReport: true,
        rawDrawerOpen: false,
        onToggleRawDrawer: vi.fn(),
        onView: vi.fn(),
        onStatus: vi.fn(),
        onOpenFullscreen: vi.fn(),
      }),
    );

    expect(html).toContain('Agent 对话');
    expect(html).toContain('报告预览');
    expect(html).toContain('查看原始录屏与素材');
    expect(html).toContain('打开设置');
    expect(html).not.toContain('事项清单');
    expect(html).not.toContain('原始时间轴');
    expect(html).not.toContain('审核状态');
  });
});
