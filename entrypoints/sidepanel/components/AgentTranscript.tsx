import { Brain, CheckCircle2, ChevronDown, CircleSlash, History, Minimize2, Pencil } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ChatMessage } from '../../../src/types/schema';
import {
  buildTranscriptModel,
  groupTranscriptEntries,
  type ExecutionTrace,
  type LiveTurn,
  type ResultView,
  type ToolEntry,
  type ToolProgressLike,
} from './agentTranscriptModel';
import { AssistantMarkdown } from './AssistantMarkdown';
import { ToolCallCard } from './ToolCallCard';

function formatCompactTokens(tokens: number | undefined): string | undefined {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return undefined;
  return tokens >= 1_000 ? `${(tokens / 1_000).toFixed(1)}K tokens` : `${tokens} tokens`;
}

function formatTraceSeconds(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return undefined;
  return `${(ms / 1000).toFixed(1)}s`;
}

function ExecutionTraceCard({
  trace,
  onJump,
}: {
  trace: ExecutionTrace;
  onJump?: (view: ResultView) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!trace.active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [trace.active]);

  const toolSteps = trace.steps.filter((s): s is ToolEntry => s.kind === 'tool');
  const thinkingSteps = trace.steps.filter((s) => s.kind === 'thinking');
  const completedToolCount = toolSteps.filter((t) => !t.pending && !t.aborted).length;
  const errorCount = toolSteps.filter((t) => Boolean(t.error)).length;

  const liveElapsedMs =
    trace.active && trace.startedAt !== undefined
      ? Math.max(0, now - trace.startedAt)
      : trace.durationMs;
  const durationLabel = formatTraceSeconds(liveElapsedMs);
  const usageLabel = formatCompactTokens(trace.usage?.totalTokens);
  const metaSuffix = [
    durationLabel ? `耗时 ${durationLabel}` : undefined,
    usageLabel,
  ]
    .filter(Boolean)
    .join(' · ');

  const latestActiveTool = [...toolSteps].reverse().find((t) => t.pending);

  let summaryText: string;
  if (trace.active) {
    const statusLabel = trace.liveStatus || '正在构建报告…';
    summaryText = durationLabel ? `${statusLabel} · ${durationLabel}` : statusLabel;
  } else if (trace.aborted) {
    summaryText = `已停止（已完成 ${completedToolCount} 步）`;
  } else if (toolSteps.length > 0 && thinkingSteps.length > 0) {
    const base =
      errorCount > 0
        ? `已深度分析并完成 ${toolSteps.length} 步构建（含 ${errorCount} 处自动重试）`
        : `✓ 已深度分析并完成 ${toolSteps.length} 步构建`;
    summaryText = metaSuffix ? `${base} · ${metaSuffix}` : base;
  } else if (toolSteps.length > 0) {
    const base =
      errorCount > 0
        ? `已完成 ${toolSteps.length} 步构建（含 ${errorCount} 处自动重试）`
        : `✓ 已完成 ${toolSteps.length} 步构建`;
    summaryText = metaSuffix ? `${base} · ${metaSuffix}` : base;
  } else {
    summaryText = metaSuffix ? `已深度分析 · ${metaSuffix}` : '已深度分析';
  }

  const toneClass = trace.active
    ? 'copilot-trace-active'
    : trace.aborted
      ? 'copilot-trace-aborted'
      : '';

  return (
    <details
      data-testid="transcript-execution-trace"
      className={`copilot-trace ${toneClass}`.trim()}
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="copilot-trace-pill">
        {trace.active ? (
          <span className="copilot-tool-spinner" aria-hidden />
        ) : trace.aborted ? (
          <CircleSlash size={13} className="copilot-trace-icon-aborted" aria-hidden />
        ) : (
          <CheckCircle2 size={13} className="copilot-trace-icon-done" aria-hidden />
        )}
        <span className="copilot-trace-summary">{summaryText}</span>
        <ChevronDown size={12} className="copilot-trace-chevron" aria-hidden />
      </summary>

      {trace.active && !expanded && latestActiveTool && (
        <div className="copilot-trace-live-card">
          <ToolCallCard tool={latestActiveTool} onJump={onJump} />
        </div>
      )}

      <div className="copilot-trace-body">
        {trace.steps.map((step) =>
          step.kind === 'thinking' ? (
            <div key={step.key} data-testid="transcript-thinking" className="copilot-trace-thinking">
              <div className="copilot-trace-thinking-head">
                <Brain size={11} aria-hidden />
                <span>{step.active ? '深度分析中…' : '分析思路'}</span>
              </div>
              <p>{step.text}</p>
            </div>
          ) : (
            <ToolCallCard key={step.key} tool={step} onJump={onJump} />
          ),
        )}
      </div>
    </details>
  );
}

export interface TranscriptCheckpointHint {
  id: string;
  userTurnIndex: number;
  label: string;
  reportVersion?: number;
}

export function AgentTranscript({
  messages,
  tools,
  live,
  legacy,
  checkpoints,
  onRewindCheckpoint,
  onEditAndResend,
  onJump,
  emptyState,
  children,
}: {
  messages: ReadonlyArray<AgentMessage>;
  tools: ReadonlyArray<ToolProgressLike>;
  live: LiveTurn;
  legacy: ReadonlyArray<ChatMessage>;
  checkpoints?: ReadonlyArray<TranscriptCheckpointHint>;
  onRewindCheckpoint?: (checkpointId: string) => void;
  onEditAndResend?: (checkpointId: string, text: string) => void;
  onJump?: (view: ResultView) => void;
  emptyState?: ReactNode;
  children?: ReactNode;
}) {
  const thread = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { entries } = buildTranscriptModel(messages, tools, { ...live, legacy });
  const isStreaming = Boolean(live.liveRun ? live.liveRun.active : live.active);
  const grouped = groupTranscriptEntries(
    entries,
    isStreaming,
    live.liveRun?.message,
    live.liveRun?.usage,
  );

  useEffect(() => {
    if (follow.current && thread.current) {
      thread.current.scrollTop = thread.current.scrollHeight;
    }
  }, [
    messages,
    tools,
    grouped.length,
    live.text,
    live.reasoning,
    live.liveRun?.currentTurnText,
    live.liveRun?.steps.length,
    children,
  ]);

  const checkpointByEntryKey = new Map<string, TranscriptCheckpointHint>();
  if (!isStreaming && checkpoints && checkpoints.length > 0) {
    const cpByTurn = new Map<number, TranscriptCheckpointHint>();
    for (const cp of checkpoints) {
      cpByTurn.set(cp.userTurnIndex, cp);
    }
    let idx = 0;
    for (const entry of grouped) {
      if (entry.kind === 'user') {
        const match = cpByTurn.get(idx);
        if (match) checkpointByEntryKey.set(entry.key, match);
        idx += 1;
      }
    }
  }

  return (
    <div
      ref={thread}
      className="copilot-thread"
      aria-label="Agent 对话记录"
      onScroll={(event) => {
        const element = event.currentTarget;
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60;
      }}
    >
      {grouped.length === 0 && emptyState}
      {grouped.map((entry) => {
        if (entry.kind === 'user') {
          const matchingCp = checkpointByEntryKey.get(entry.key);
          return (
            <div key={entry.key} className="copilot-bubble-row copilot-bubble-row-user">
              <div className="copilot-user-bubble-wrap">
                <p data-testid="transcript-user" className="copilot-bubble copilot-bubble-user">
                  <span className="sr-only">你</span>
                  {entry.text}
                </p>
                {matchingCp && (onEditAndResend || onRewindCheckpoint) && (
                  <div className="copilot-bubble-actions">
                    {onEditAndResend && (
                      <button
                        type="button"
                        className="copilot-bubble-action-btn"
                        title="回溯至此步并编辑重发"
                        onClick={() => onEditAndResend(matchingCp.id, entry.text)}
                      >
                        <Pencil size={10} aria-hidden />
                        编辑重发
                      </button>
                    )}
                    {onRewindCheckpoint && (
                      <button
                        type="button"
                        className="copilot-bubble-action-btn"
                        title="同步回溯对话与报告至此轮之前"
                        onClick={() => onRewindCheckpoint(matchingCp.id)}
                      >
                        <History size={10} aria-hidden />
                        回溯至此
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        }
        if (entry.kind === 'execution_trace') {
          return <ExecutionTraceCard key={entry.key} trace={entry} onJump={onJump} />;
        }
        if (entry.kind === 'compaction') {
          const saved = Math.max(0, entry.beforeTokens - entry.afterTokens);
          const savedLabel = formatCompactTokens(saved);
          return (
            <details
              key={entry.key}
              data-testid="transcript-compaction"
              className="copilot-compaction"
            >
              <summary className="copilot-compaction-pill">
                <Minimize2 size={12} aria-hidden />
                <span className="copilot-compaction-title">
                  {entry.mode === 'auto' ? '已自动压缩上下文' : '已手动压缩上下文'} · 折叠 {entry.compactedCount} 条消息
                  {savedLabel ? `（节省 ${savedLabel}）` : ''}
                </span>
                <ChevronDown size={12} className="copilot-trace-chevron" aria-hidden />
              </summary>
              <div className="copilot-compaction-body">
                {entry.focusInstruction && (
                  <p className="copilot-compaction-focus">保留重点：{entry.focusInstruction}</p>
                )}
                <AssistantMarkdown text={entry.summary} />
              </div>
            </details>
          );
        }
        return (
          <div key={entry.key} className="copilot-bubble-row">
            <div
              data-testid="transcript-assistant"
              className={`copilot-bubble copilot-bubble-assistant${entry.live ? ' copilot-assistant-live' : ''}`}
              aria-live={entry.live ? 'polite' : undefined}
              aria-label={entry.live ? '模型生成内容' : undefined}
            >
              <span className="sr-only">助手</span>
              <AssistantMarkdown text={entry.text} />
              {entry.live && <span className="stream-cursor" aria-hidden />}
            </div>
          </div>
        );
      })}
      {children}
    </div>
  );
}
