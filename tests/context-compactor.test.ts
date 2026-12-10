import { describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import {
  applyL1MicroCompaction,
  buildCompactionPrompt,
  compactConversationMessages,
  convertAgentMessagesToLlm,
  findSafeCompactionSplitIndex,
  isCompactionMessage,
  sliceActiveContextWindow,
  type CompactionSummaryMessage,
} from '../src/ai/contextCompactor';
import type { ModelProfile } from '../src/types/schema';

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const baseProfile: ModelProfile = {
  id: 'main-profile',
  profileName: 'Main Model',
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
    maxImagesPerTurn: 8,
    supportsNativeAudio: false,
    supportsStructuredOutput: 'json_object',
    supportsToolCalling: true,
    maxPayloadMB: 20,
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
  },
};

function userMsg(text: string, ts: number, withImage = false): UserMessage {
  return {
    role: 'user',
    content: withImage
      ? [
          { type: 'text', text },
          { type: 'image', data: 'IMG_DATA_' + 'A'.repeat(200), mimeType: 'image/webp' },
        ]
      : text,
    timestamp: ts,
  };
}

function assistantText(text: string, ts: number): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'walkthrough-openai_compatible',
    provider: 'walkthrough',
    model: 'gpt-4o',
    usage: ZERO_USAGE,
    stopReason: 'stop',
    timestamp: ts,
  };
}

function assistantTool(toolCallId: string, toolName: string, ts: number): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'toolCall', id: toolCallId, name: toolName, arguments: { query: 'test' } }],
    api: 'walkthrough-openai_compatible',
    provider: 'walkthrough',
    model: 'gpt-4o',
    usage: ZERO_USAGE,
    stopReason: 'toolUse',
    timestamp: ts,
  };
}

function toolResult(toolCallId: string, toolName: string, text: string, ts: number, withImage = false): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId,
    toolName,
    content: withImage
      ? [
          { type: 'text', text },
          { type: 'image', data: 'TOOL_IMG_' + 'B'.repeat(200), mimeType: 'image/webp' },
        ]
      : [{ type: 'text', text }],
    isError: false,
    timestamp: ts,
  };
}

describe('contextCompactor — L1 micro-compaction & observation masking', () => {
  it('evicts images from turns older than keepImageTurns while preserving recent images', () => {
    const messages: AgentMessage[] = [
      userMsg('第一轮带图', 1, true),
      assistantTool('c1', 'request_extra_frame', 2),
      toolResult('c1', 'request_extra_frame', 'frame-1', 3, true),
      assistantText('第一轮完成', 4),
      userMsg('第二轮带图', 5, true),
      assistantText('第二轮完成', 6),
    ];

    const res = applyL1MicroCompaction(messages, {
      keepImageTurns: 1,
      pruneOldToolOutputs: false,
    });

    expect(res.evictedImages).toBe(2);
    // First user msg and old toolResult images were replaced by text placeholders
    const firstUserParts = (res.messages[0] as UserMessage).content as Array<{ type: string; text?: string }>;
    expect(firstUserParts.some((p) => p.type === 'image')).toBe(false);
    expect(firstUserParts.some((p) => p.type === 'text' && p.text?.includes('像素已卸载'))).toBe(true);

    const oldToolParts = (res.messages[2] as ToolResultMessage).content;
    expect(oldToolParts.some((p) => p.type === 'image')).toBe(false);

    // Most recent image-bearing message (index 4) keeps its image intact
    const latestUserParts = (res.messages[4] as UserMessage).content as Array<{ type: string }>;
    expect(latestUserParts.some((p) => p.type === 'image')).toBe(true);
  });

  it('masks large old read-tool outputs while keeping recent tool outputs intact', () => {
    const hugeEvidence = 'E'.repeat(2_500);
    const messages: AgentMessage[] = [
      userMsg('开始分析', 1),
      assistantTool('c1', 'get_session_evidence', 2),
      toolResult('c1', 'get_session_evidence', hugeEvidence, 3),
      assistantText('步骤1完毕', 4),
      userMsg('继续', 5),
      assistantTool('c2', 'get_current_report', 6),
      toolResult('c2', 'get_current_report', 'R'.repeat(2_000), 7),
      assistantText('步骤2完毕', 8),
      userMsg('再检查下', 9),
      assistantTool('c3', 'get_current_report', 10),
      toolResult('c3', 'get_current_report', 'C'.repeat(2_000), 11),
    ];

    const res = applyL1MicroCompaction(messages, {
      keepImageTurns: 1,
      pruneOldToolOutputs: true,
      toolOutputCharLimit: 1_200,
      keepRecentToolTurns: 1,
    });

    expect(res.maskedToolResults).toBe(2);
    const firstResultText = ((res.messages[2] as ToolResultMessage).content[0] as { text: string }).text;
    expect(firstResultText).toContain('历史工具输出已折叠');
    expect(firstResultText).toContain('get_session_evidence');
    expect(firstResultText.length).toBeLessThan(200);

    // Most recent toolResult (index 10) stays intact!
    const latestResultText = ((res.messages[10] as ToolResultMessage).content[0] as { text: string }).text;
    expect(latestResultText).toBe('C'.repeat(2_000));
  });
});

describe('contextCompactor — atomic safe boundary splitting', () => {
  it('never splits an assistant toolCall from its paired toolResult messages', () => {
    const messages: AgentMessage[] = [
      userMsg('第一轮需求 ' + '长文本'.repeat(400), 1),
      assistantTool('tc-1', 'init_report', 2),
      toolResult('tc-1', 'init_report', '{"heroBlockId":"hero-1"}', 3),
      assistantText('已创建封面', 4),
      userMsg('第二轮微调 ' + '细节'.repeat(200), 5),
      assistantTool('tc-2', 'update_report_block', 6),
      toolResult('tc-2', 'update_report_block', '{"ok":true}', 7),
      assistantText('已更新模块', 8),
    ];

    // Try every possible keepRecentTokens budget from 10 to 5000:
    // the split index MUST NEVER land on a toolResult!
    for (const budget of [10, 50, 150, 400, 800, 1500, 3000]) {
      const splitIndex = findSafeCompactionSplitIndex(messages, budget, 'openai_compatible');
      if (splitIndex > 0) {
        expect(messages[splitIndex]?.role).not.toBe('toolResult');
        // And the message immediately before splitIndex must NOT be an assistant with toolCalls!
        const before = messages[splitIndex - 1];
        if (before?.role === 'assistant') {
          expect(before.content.some((b) => b.type === 'toolCall')).toBe(false);
        }
      }
    }
  });
});

describe('contextCompactor — L2 structured compaction & convertAgentMessagesToLlm', () => {
  it('builds a 6-section compaction prompt with focusInstruction and reportOutline', () => {
    const prompt = buildCompactionPrompt(
      [userMsg('把第 2 步加上接口报错', 1), assistantText('好的已更新', 2)],
      {
        previousSummary: '旧摘要内容',
        reportOutline: '1. [blockId=hero-1] (hero) 封面',
        focusInstruction: '务必保留全部 HTTP 500 报错与 screenshotId',
      },
    );
    expect(prompt).toContain('用户核心目标与偏好');
    expect(prompt).toContain('关键录屏事实与已验证证据');
    expect(prompt).toContain('当前报告结构快照');
    expect(prompt).toContain('旧摘要内容');
    expect(prompt).toContain('blockId=hero-1');
    expect(prompt).toContain('务必保留全部 HTTP 500 报错与 screenshotId');
  });

  it('compacts older messages using the active main model, preserves full UI history, and re-injects report outline', async () => {
    const sysMsg: AgentMessage = { role: 'system', content: '你是专业报告 Agent', timestamp: 0 };
    const fullHistory: AgentMessage[] = [
      sysMsg,
      userMsg('请分析这段支付失败录屏。' + '补充描述'.repeat(500), 1, true),
      assistantTool('tc-1', 'init_report', 2),
      toolResult('tc-1', 'init_report', '{"heroBlockId":"hero-1"}', 3),
      assistantText('已完成初版报告构建，包含支付 500 问题卡。', 4),
      userMsg('把问题卡标题改得更简洁一些', 5),
      assistantText('已为您精简问题卡标题。', 6),
    ];

    const summarize = vi.fn(async () => '## 用户核心目标与偏好\n精简支付 500 报告\n## 关键录屏事实与已验证证据\nscreenshotId=frame-1');
    const result = await compactConversationMessages({
      allMessages: fullHistory,
      profile: baseProfile,
      keepRecentTokens: 200,
      mode: 'manual',
      focusInstruction: '保留支付接口错误细节',
      reportOutline: '已有报告《支付异常》，当前模块列表：\n1. [blockId=hero-1] (hero) 支付异常\n2. [blockId=issue_card-1] (issue_card) 支付 500',
      summarize,
    });

    expect(summarize).toHaveBeenCalledTimes(1);
    expect(result.compactedCount).toBeGreaterThanOrEqual(2);
    expect(result.afterTokens).toBeLessThan(result.beforeTokens);
    expect(result.savedTokens).toBeGreaterThan(0);
    expect(isCompactionMessage(result.entry)).toBe(true);
    expect(result.entry.mode).toBe('manual');
    expect(result.entry.focusInstruction).toBe('保留支付接口错误细节');
    expect(result.entry.summary).toContain('blockId=issue_card-1');

    // Full UI transcript keeps old messages BEFORE compaction divider + compaction entry + kept tail!
    expect(result.updatedFullTranscript.some((m) => isCompactionMessage(m))).toBe(true);
    expect(result.updatedFullTranscript.length).toBe(fullHistory.length + 1);

    // LLM active window starts from system message + compaction entry (older messages excluded!)
    const window = sliceActiveContextWindow(result.updatedFullTranscript);
    expect(window.systemMessages).toHaveLength(1);
    expect(window.latestCompaction?.id).toBe(result.entry.id);
    expect(window.activeMessages[0]).toEqual(result.entry);

    // convertAgentMessagesToLlm converts compaction to clean user summary and merges adjacent user turns
    const llmMessages = convertAgentMessagesToLlm(result.updatedFullTranscript);
    expect(llmMessages[0]?.role).toBe('system');
    expect(llmMessages.some((m) => (m as { role: string }).role === 'compaction')).toBe(false);
    expect(JSON.stringify(llmMessages)).toContain('对话历史压缩摘要');
    expect(JSON.stringify(llmMessages)).toContain('blockId=issue_card-1');
    // No two consecutive user messages!
    for (let i = 1; i < llmMessages.length; i += 1) {
      expect(llmMessages[i - 1]?.role === 'user' && llmMessages[i]?.role === 'user').toBe(false);
    }
  });

  it('drops orphaned leading toolResult messages in convertAgentMessagesToLlm defensively', () => {
    const compaction: CompactionSummaryMessage = {
      role: 'compaction',
      id: 'cmp-1',
      summary: '摘要',
      beforeTokens: 5000,
      afterTokens: 500,
      compactedCount: 4,
      mode: 'auto',
      timestamp: 10,
    };
    const broken: AgentMessage[] = [
      { role: 'system', content: 'sys', timestamp: 0 },
      compaction,
      toolResult('orphan-id', 'get_current_report', 'orphan', 11),
      userMsg('下一轮提问', 12),
    ];

    const llm = convertAgentMessagesToLlm(broken);
    expect(llm.some((m) => m.role === 'toolResult')).toBe(false);
    expect(llm.map((m) => m.role)).toEqual(['system', 'user']);
  });
});
