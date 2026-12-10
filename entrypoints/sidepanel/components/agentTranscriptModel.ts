/**
 * Pure presentation model for the V3 unified zero-jump Agent conversation flow.
 * - Filters intermediate filler noise ("...", short transition prose on tool turns)
 * - Merges ALL thinking + tool steps across subturns into ONE unified ExecutionTrace capsule
 * - Guarantees streaming and persisted states render with identical DOM & zero duplicate conclusions
 */
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { isCompactionMessage } from '../../../src/ai/contextCompactor';
import {
  formatShortDuration,
  humanizeError,
  humanizeToolAction,
  sanitizeUserFacingText,
} from '../../../src/shared/humanizeToolUi';
import type { ChatMessage } from '../../../src/types/schema';
import type { LiveRunState } from '../hooks/useWorkbenchStream';

export interface ToolProgressLike {
  id: string;
  name: string;
  done: boolean;
  args?: Record<string, unknown>;
  image?: { data: string; mimeType: string };
  error?: string;
  durationMs?: number;
  aborted?: boolean;
}

export interface LiveTurn {
  text: string;
  reasoning: string;
  active?: boolean;
  stopReason?: 'stop' | 'aborted' | 'error';
  thinkingStartedAt?: number;
  thinkingEndedAt?: number;
  thinkingElapsedMs?: number;
  legacy?: ReadonlyArray<ChatMessage>;
  liveRun?: LiveRunState;
}

export type ResultView = 'report';

export interface ToolEntry {
  kind: 'tool';
  key: string;
  toolCallId: string;
  name: string;
  label: string;
  args: Record<string, unknown>;
  pending: boolean;
  aborted: boolean;
  error?: string;
  image?: { data: string; mimeType: string };
  timestampMs?: number;
  durationMs?: number;
  jumpTab?: ResultView;
  jumpLabel?: string;
}

export interface ThinkingStep {
  kind: 'thinking';
  key: string;
  text: string;
  active?: boolean;
  startedAt?: number;
  endedAt?: number;
  elapsedMs?: number;
  durationMs?: number;
}

export interface ExecutionTrace {
  kind: 'execution_trace';
  key: string;
  active: boolean;
  aborted: boolean;
  hasError: boolean;
  startedAt?: number;
  durationMs?: number;
  /** 当前阶段或进行中步骤文案（如「正在添加核心操作时间线…」或重试倒计时） */
  liveStatus?: string;
  /** 本回合累计真实 Token 消耗（来自上游 usage） */
  usage?: { input: number; output: number; cacheRead: number; totalTokens: number };
  steps: Array<
    | { kind: 'thinking'; key: string; text: string; active?: boolean; durationMs?: number }
    | ToolEntry
  >;
}

export interface CompactionEntry {
  kind: 'compaction';
  key: string;
  summary: string;
  beforeTokens: number;
  afterTokens: number;
  compactedCount: number;
  mode: 'auto' | 'manual';
  focusInstruction?: string;
}

export type TranscriptEntry =
  | { kind: 'user'; key: string; text: string }
  | { kind: 'assistant'; key: string; text: string; live: boolean }
  | ThinkingStep
  | ToolEntry
  | CompactionEntry;

export type GroupedTranscriptEntry =
  | { kind: 'user'; key: string; text: string }
  | { kind: 'assistant'; key: string; text: string; live: boolean }
  | ExecutionTrace
  | CompactionEntry;

export function entryText(entry: TranscriptEntry): string | undefined {
  if (entry.kind === 'tool') return undefined;
  if (entry.kind === 'compaction') return entry.summary;
  return entry.text;
}

export interface TranscriptModel {
  entries: TranscriptEntry[];
}

export function toolCardTimestamp(tool: ToolProgressLike): number | undefined {
  const value = tool.args?.timestampMs;
  return typeof value === 'number' ? value : undefined;
}

export function toolCardText(
  name: string,
  args: Record<string, unknown>,
  running: boolean,
  error?: string,
): string {
  return humanizeToolAction(name, args, running, error).text;
}

const PURE_PUNCT_OR_DOTS_RE = /^[\s.。…·\-–—•,，!！?？:：;；]+$/;

/**
 * 统一过滤中间过程噪音（如 `"..."`、纯标点、以及工具调用子轮中的短过渡口水话），
 * 杜绝碎泡污染对话流。
 */
export function isIntermediateFillerText(text: string, hasToolCallsInTurn: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (PURE_PUNCT_OR_DOTS_RE.test(trimmed)) return true;
  if (hasToolCallsInTurn && trimmed.length <= 28) return true;
  return false;
}

const NEW_USER_DELIMITER = '【用户指令】\n';
const INTERNAL_DEFAULT_PROMPT = '请深度理解本次录屏，剪枝去噪并生成高颜值组件化报告。';

/**
 * 如果 Agent 消息是后端包装后的完整上下文 Prompt，只提取干净的用户指令展示在用户气泡中；
 * 同时兼容新版 `\n\n【用户指令】\n`（保留全部 Shift+Enter 多行内容）与旧版 `用户要求：`。
 */
export function extractCleanUserDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const newIdx = trimmed.lastIndexOf(NEW_USER_DELIMITER);
  if (newIdx !== -1) {
    const after = trimmed.slice(newIdx + NEW_USER_DELIMITER.length).trim();
    const cleaned = after
      .replace(/\n\n本窗口图集批次\s+\d+\/\d+[\s\S]*$/, '')
      .trim();
    if (!cleaned || cleaned === INTERNAL_DEFAULT_PROMPT) return '生成智能报告';
    return sanitizeUserFacingText(cleaned);
  }

  if (trimmed.includes('会话页面：') && trimmed.includes('用户要求：')) {
    const legacyIdx = trimmed.lastIndexOf('用户要求：');
    const after = trimmed.slice(legacyIdx + '用户要求：'.length);
    const stripped = after
      .replace(/\n\n(?:语音转写|关键帧索引|交互时间线|本窗口图集批次)[\s\S]*$/, '')
      .trim();
    if (!stripped || stripped === INTERNAL_DEFAULT_PROMPT) return '生成智能报告';
    return sanitizeUserFacingText(stripped);
  }

  return sanitizeUserFacingText(trimmed);
}

const REPORT_MUTATING_TOOLS = new Set([
  'init_report',
  'add_report_block',
  'update_report_block',
  'remove_report_block',
]);

function toolEntry(
  progress: ToolProgressLike,
  live: LiveTurn,
  result?: Extract<AgentMessage, { role: 'toolResult' }>,
): ToolEntry {
  const { id, name, args = {}, durationMs } = progress;
  const rawResultError = result?.isError
    ? result.content.map((part) => (part.type === 'text' ? part.text : '')).join('') || '步骤未完成'
    : undefined;
  const complete = Boolean(result || progress.done);
  const aborted = Boolean(
    progress.aborted ||
      rawResultError?.startsWith('[中止]') ||
      progress.error?.startsWith('[中止]') ||
      (!complete && live.stopReason === 'aborted'),
  );
  const pending = !complete && !aborted && live.active !== false;
  const rawError = rawResultError ?? progress.error;
  const error = rawError && !aborted ? humanizeError(rawError) : undefined;
  const image = progress.image ?? result?.content.find((part) => part.type === 'image');
  const humanized = humanizeToolAction(name, args, pending, error);

  return {
    kind: 'tool',
    key: `tool-${id}`,
    toolCallId: id,
    name,
    label: humanized.label,
    args,
    pending,
    aborted,
    durationMs,
    image,
    timestampMs: toolCardTimestamp(progress),
    error: error ?? (!complete && !pending && !aborted ? '步骤未完成' : undefined),
    ...(complete && !error && !aborted && REPORT_MUTATING_TOOLS.has(name)
      ? { jumpTab: 'report' as const, jumpLabel: '预览报告' }
      : {}),
  };
}

function hasPersistedFinalReplyInLastTurn(entries: ReadonlyArray<TranscriptEntry>): boolean {
  for (let cursor = entries.length - 1; cursor >= 0; cursor -= 1) {
    const entry = entries[cursor];
    if (!entry) continue;
    if (entry.kind === 'user') return false;
    if (entry.kind === 'assistant' && !entry.live) return true;
  }
  return false;
}

export function buildTranscriptModel(
  messages: ReadonlyArray<AgentMessage>,
  tools: ReadonlyArray<ToolProgressLike>,
  live: LiveTurn = { text: '', reasoning: '', legacy: [] },
): TranscriptModel {
  const entries: TranscriptEntry[] = [];
  if (messages.length === 0 && live.legacy) {
    for (const message of live.legacy) {
      if (message.role === 'system') continue;
      const text =
        message.role === 'user'
          ? extractCleanUserDisplay(message.content)
          : sanitizeUserFacingText(message.content);
      if (!text) continue;
      entries.push({
        kind: message.role === 'user' ? 'user' : 'assistant',
        key: message.id,
        text,
        ...(message.role === 'assistant' ? { live: false } : {}),
      } as TranscriptEntry);
    }
  }

  const resultsByCall = new Map<string, Extract<AgentMessage, { role: 'toolResult' }>>();
  for (const message of messages) {
    if (message.role === 'toolResult') resultsByCall.set(message.toolCallId, message);
  }
  const liveTools = new Map(tools.map((tool) => [tool.id, tool]));

  let index = 0;
  for (const message of messages) {
    index += 1;
    if (isCompactionMessage(message)) {
      entries.push({
        kind: 'compaction',
        key: `cmp-${message.id}-${index}`,
        summary: message.summary,
        beforeTokens: message.beforeTokens,
        afterTokens: message.afterTokens,
        compactedCount: message.compactedCount,
        mode: message.mode,
        focusInstruction: message.focusInstruction,
      });
    } else if (message.role === 'user') {
      const rawText =
        typeof message.content === 'string'
          ? message.content
          : message.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
      const clean = extractCleanUserDisplay(rawText);
      if (clean) entries.push({ kind: 'user', key: `u${index}`, text: clean });
    } else if (message.role === 'assistant') {
      const thinking = message.content
        .filter((b): b is { type: 'thinking'; thinking: string } => b.type === 'thinking')
        .map((b) => b.thinking)
        .join('')
        .trim();
      if (thinking) entries.push({ kind: 'thinking', key: `t${index}`, text: thinking });

      let hasToolCallsInTurn = false;
      for (const block of message.content) {
        if (block.type !== 'toolCall') continue;
        hasToolCallsInTurn = true;
        const result = resultsByCall.get(block.id);
        const progress = liveTools.get(block.id);
        entries.push(
          toolEntry(
            {
              id: block.id,
              name: block.name,
              done: false,
              args: block.arguments,
              ...progress,
            },
            live,
            result,
          ),
        );
        liveTools.delete(block.id);
      }

      const rawAssistantText = message.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();
      if (rawAssistantText && !isIntermediateFillerText(rawAssistantText, hasToolCallsInTurn)) {
        entries.push({ kind: 'assistant', key: `a${index}`, text: rawAssistantText, live: false });
      }
    }
  }

  const liveActive = Boolean(live.liveRun ? live.liveRun.active : live.active);
  const persistedLastReply = hasPersistedFinalReplyInLastTurn(entries);

  // 防线 3：只要 live 已非活跃且落盘 messages 最后一轮已存在最终助手回复，一律忽略 live（数学上杜绝双结论）
  if (!liveActive && persistedLastReply) {
    return { entries };
  }

  const run = live.liveRun;
  if (run) {
    // 乐观用户气泡：发送瞬间即在界面可见；若落盘最后一条已是同一用户指令则不重复追加
    const lastUser = [...entries].reverse().find((e) => e.kind === 'user');
    const alreadyHasThisUser =
      lastUser?.kind === 'user' &&
      lastUser.text === run.userDisplayText &&
      entries[entries.length - 1] === lastUser;
    if (run.userDisplayText && !alreadyHasThisUser) {
      entries.push({
        kind: 'user',
        key: `live-user-${run.requestId}`,
        text: run.userDisplayText,
      });
    }

    for (const step of run.steps) {
      if (step.kind === 'thinking') {
        if (step.text?.trim()) {
          entries.push({
            kind: 'thinking',
            key: `live-${step.id}`,
            text: step.text,
            active: run.active && step.endedAt === undefined,
            startedAt: step.startedAt,
            endedAt: step.endedAt,
            durationMs: step.durationMs,
          });
        }
      } else if (step.kind === 'tool') {
        if (entries.some((e) => e.kind === 'tool' && e.toolCallId === step.id)) continue;
        entries.push(
          toolEntry(
            {
              id: step.id,
              name: step.toolName ?? 'tool',
              done: Boolean(step.done),
              args: step.args,
              image: step.image,
              error: step.error,
              durationMs: step.durationMs,
              aborted: step.aborted,
            },
            {
              ...live,
              active: run.active,
              stopReason: run.stopReason ?? live.stopReason,
            },
          ),
        );
      }
    }

    for (const steer of run.steers) {
      entries.push({
        kind: 'user',
        key: `live-${steer.id}`,
        text: steer.text,
      });
    }

    const currentText = run.currentTurnText.trim();
    if (currentText && !isIntermediateFillerText(currentText, false)) {
      entries.push({
        kind: 'assistant',
        key: `live-text-${run.requestId}`,
        text: run.currentTurnText,
        live: run.active,
      });
    }
    return { entries };
  }

  // 兼容旧式平铺 live 调用（单测或未携带 liveRun 的调用）
  let turnHasSettledThinking = false;
  for (let cursor = entries.length - 1; cursor >= 0; cursor -= 1) {
    const entry = entries[cursor];
    if (entry?.kind === 'user') break;
    if (entry?.kind === 'thinking') {
      turnHasSettledThinking = true;
      break;
    }
  }
  if (
    live.reasoning &&
    !(turnHasSettledThinking && !live.active) &&
    !entries.some((entry) => entry.kind === 'thinking' && entry.text === live.reasoning)
  ) {
    entries.push({
      kind: 'thinking',
      key: 'live-thinking',
      text: live.reasoning,
      active: live.active && live.thinkingEndedAt === undefined,
      startedAt: live.thinkingStartedAt,
      endedAt: live.thinkingEndedAt,
      elapsedMs: live.thinkingElapsedMs,
    });
  }

  for (const progress of liveTools.values()) entries.push(toolEntry(progress, live));

  if (live.text && !isIntermediateFillerText(live.text, false)) {
    let lastAssistant: TranscriptEntry | undefined;
    for (let cursor = entries.length - 1; cursor >= 0; cursor -= 1) {
      const entry = entries[cursor];
      if (entry?.kind === 'user') break;
      if (entry?.kind === 'assistant') {
        lastAssistant = entry;
        break;
      }
    }
    const settledText = lastAssistant ? (entryText(lastAssistant) ?? '') : '';
    const isSettledPrefix =
      settledText.length > 0 &&
      (settledText.startsWith(live.text) || live.text.startsWith(settledText));
    if (!isSettledPrefix) {
      entries.push({
        kind: 'assistant',
        key: 'live-text',
        text: live.text,
        live: live.active !== false,
      });
    }
  }
  return { entries };
}

/**
 * 回合级统一聚合：将同一用户消息到最终助手回复之间跨越任意子轮的
 * 全部 thinking 与全部 tool 步骤合并进唯一 1 条 ExecutionTrace 折叠胶囊！
 */
export function groupTranscriptEntries(
  entries: ReadonlyArray<TranscriptEntry>,
  isStreaming: boolean,
  liveStatus?: string,
  liveUsage?: { input: number; output: number; cacheRead: number; totalTokens: number },
): GroupedTranscriptEntry[] {
  const result: GroupedTranscriptEntry[] = [];
  let traceSteps: Array<
    | { kind: 'thinking'; key: string; text: string; active?: boolean; durationMs?: number }
    | ToolEntry
  > = [];
  let traceStartedAt: number | undefined;

  const flushTrace = (isTail: boolean) => {
    if (traceSteps.length === 0) return;
    const tools = traceSteps.filter((s): s is ToolEntry => s.kind === 'tool');
    const hasPendingTool = tools.some((t) => t.pending);
    const hasActiveThinking = traceSteps.some((s) => s.kind === 'thinking' && s.active);
    const active = (isStreaming && isTail) || hasPendingTool || hasActiveThinking;
    const aborted = !active && tools.some((t) => t.aborted);
    const hasError = tools.some((t) => Boolean(t.error));

    let totalDurationMs = 0;
    let hasDuration = false;
    for (const step of traceSteps) {
      if (step.durationMs !== undefined) {
        totalDurationMs += step.durationMs;
        hasDuration = true;
      }
    }

    const activeTool = [...tools].reverse().find((t) => t.pending);
    const derivedLiveStatus = activeTool
      ? humanizeToolAction(activeTool.name, activeTool.args, true).text
      : liveStatus || (hasActiveThinking ? '正在深度分析录屏素材…' : undefined);

    result.push({
      kind: 'execution_trace',
      key: `trace-${traceSteps[0]!.key}-${traceSteps.length}`,
      active,
      aborted,
      hasError,
      startedAt: traceStartedAt,
      durationMs: hasDuration ? totalDurationMs : undefined,
      liveStatus: active ? derivedLiveStatus : undefined,
      ...(isTail && liveUsage && liveUsage.totalTokens > 0 ? { usage: liveUsage } : {}),
      steps: traceSteps,
    });
    traceSteps = [];
    traceStartedAt = undefined;
  };

  for (const entry of entries) {
    if (entry.kind === 'thinking') {
      if (traceStartedAt === undefined && entry.startedAt !== undefined) {
        traceStartedAt = entry.startedAt;
      }
      const durationMs =
        entry.durationMs ??
        (entry.startedAt !== undefined && entry.endedAt !== undefined
          ? Math.max(0, entry.endedAt - entry.startedAt) + (entry.elapsedMs ?? 0)
          : entry.elapsedMs);
      traceSteps.push({
        kind: 'thinking',
        key: entry.key,
        text: entry.text,
        active: entry.active,
        durationMs,
      });
    } else if (entry.kind === 'tool') {
      traceSteps.push(entry);
    } else {
      flushTrace(false);
      result.push(entry);
    }
  }
  flushTrace(true);
  return result;
}

export function isToolOnlyTurn(message: AssistantMessage): boolean {
  return (
    message.content.length > 0 &&
    message.content.every(
      (b: AssistantMessage['content'][number]) => b.type === 'toolCall' || b.type === 'thinking',
    )
  );
}

export interface MaterialSummaryInput {
  durationMs?: number;
  transcripts: number;
  frames: number;
  events: number;
  transcribed: boolean;
}

/** 空态顶部极简素材状态胶囊文案，例如：`✓ 18 秒录屏已就绪 · 已识别语音与关键画面`。 */
export function materialSummary({
  durationMs,
  transcripts,
  frames,
  events,
  transcribed,
}: MaterialSummaryInput): string {
  const durationPrefix =
    durationMs && durationMs > 0 ? `${formatShortDuration(durationMs)}录屏已就绪` : '录屏素材已就绪';
  const parts: string[] = [`✓ ${durationPrefix}`];
  if (transcribed && transcripts > 0 && frames > 0) {
    parts.push('已识别语音与关键画面');
  } else if (transcribed && transcripts > 0) {
    parts.push('已识别语音转写');
  } else if (frames > 0) {
    parts.push(`已截取 ${frames} 张关键画面`);
  } else if (events > 0) {
    parts.push('已采集页面交互线索');
  } else {
    parts.push('点击下方一键分析生成');
  }
  return parts.join(' · ');
}
