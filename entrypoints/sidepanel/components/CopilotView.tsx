import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Bug,
  ClipboardCheck,
  CornerDownLeft,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  Gauge,
  ListPlus,
  Minimize2,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { WorkbenchRecoveryState } from '../../../src/shared/analysisProtocol';
import type { ChatMessage } from '../../../src/types/schema';
import { AgentTranscript, type TranscriptCheckpointHint } from './AgentTranscript';
import type { LiveTurn, ResultView, ToolProgressLike } from './agentTranscriptModel';
import './copilot.css';

const SCENARIO_SHORTCUTS = [
  { id: 'builtin:auto-smart', label: '智能诊断报告', icon: Sparkles },
  { id: 'builtin:bug-diagnosis', label: 'Bug 走查', icon: Bug },
  { id: 'builtin:sop-guide', label: '操作指南 SOP', icon: FileText },
  { id: 'builtin:test-spec', label: '自动化测试规格', icon: ClipboardCheck },
] as const;

interface ComposerChoice {
  id: string;
  options: ReadonlyArray<{ id: string; label: string }>;
  onChange(id: string): void;
}

export interface ReportCardSummary {
  title: string;
  subtitle: string;
  version: number;
  blockCount: number;
}

export interface ContextMeterInfo {
  usedTokens: number;
  budgetTokens: number;
  contextWindow: number;
  ratio: number;
  imageCount?: number;
  cacheReadTokens?: number;
  canCompact: boolean;
  compacting?: boolean;
}

export interface CopilotViewProps {
  messages: ReadonlyArray<AgentMessage>;
  legacy: ReadonlyArray<ChatMessage>;
  tools: ReadonlyArray<ToolProgressLike>;
  live: LiveTurn;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onQuickGenerate: (skillId?: string) => void;
  onSteer: (message: string) => boolean;
  onFollowUp?: (message: string) => boolean;
  onStop: () => void;
  onUndo?: () => void;
  onCompactContext?: (focusInstruction?: string) => void;
  contextMeter?: ContextMeterInfo;
  recoverableRun?: WorkbenchRecoveryState['recoverableRun'];
  checkpoints?: ReadonlyArray<TranscriptCheckpointHint>;
  onResumeRun?: (runId: string) => void;
  onDiscardRun?: (runId: string) => void;
  onRewindCheckpoint?: (checkpointId: string) => void;
  onEditAndResend?: (checkpointId: string, text: string) => void;
  onRetryLastFailed?: () => void;
  onJump: (view: ResultView) => void;
  onOpenFullscreen: () => void;
  onCopyAiHandoff?: () => void;
  onDownloadHtml: () => void;
  busy: boolean;
  readyToGenerate: boolean;
  materialText: string;
  processingText?: string;
  reportCard?: ReportCardSummary;
  model: ComposerChoice;
  template: ComposerChoice;
}

export function CopilotView({
  messages,
  legacy,
  tools,
  live,
  value,
  onChange,
  onSend,
  onQuickGenerate,
  onSteer,
  onFollowUp,
  onStop,
  onUndo,
  onCompactContext,
  contextMeter,
  recoverableRun,
  checkpoints,
  onResumeRun,
  onDiscardRun,
  onRewindCheckpoint,
  onEditAndResend,
  onRetryLastFailed,
  onJump,
  onOpenFullscreen,
  onCopyAiHandoff,
  onDownloadHtml,
  busy,
  readyToGenerate,
  materialText,
  processingText,
  reportCard,
  model,
  template,
}: CopilotViewProps) {
  const [steerNote, setSteerNote] = useState('');
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false);
  const [compactFocus, setCompactFocus] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 120)}px`;
  }, [value]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const canSteerNow = Boolean(live.liveRun ? live.liveRun.canSteer : live.active);
  const canSend = Boolean(value.trim()) && (!busy || canSteerNow);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSend) return;
    const trimmed = value.trim();
    if (!busy && /^\/compact(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const focus = trimmed.replace(/^\/compact\s*/i, '').trim() || undefined;
      onChange('');
      onCompactContext?.(focus);
      return;
    }
    if (!busy) {
      onSend();
      return;
    }
    if (!onSteer(trimmed)) return;
    onChange('');
    setSteerNote('已插话纠偏，Agent 会在下一步采纳');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSteerNote(''), 2500);
  }

  const meterPercent = contextMeter ? Math.min(100, Math.round(contextMeter.ratio * 100)) : 0;
  const meterTone =
    meterPercent >= 80 ? 'danger' : meterPercent >= 65 ? 'warn' : 'ok';
  const formatTokensShort = (n: number) =>
    n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n);

  const emptyState = (
    <div className="copilot-empty-wrap">
      <div className="copilot-empty-card">
        <div className="copilot-material-pill" role="status">
          {processingText ? (
            <span className="copilot-material-busy">
              <span className="copilot-tool-spinner" aria-hidden />
              <span>{processingText}</span>
            </span>
          ) : (
            <span>{materialText}</span>
          )}
        </div>

        <h2 className="copilot-empty-title">把这段录屏变成高颜值可视化报告</h2>
        <p className="copilot-empty-desc">
          Agent 会自动识别你的口述意图、剪枝去噪，生成带目录、灯箱与折叠技术线索的交互式报告。
        </p>

        <button
          type="button"
          className="btn btn-primary btn-lg copilot-hero-cta"
          disabled={busy || !readyToGenerate}
          onClick={() => onQuickGenerate()}
        >
          <Sparkles size={15} aria-hidden />
          一键生成精美报告
        </button>

        {!readyToGenerate && (
          <button
            type="button"
            className="btn btn-secondary btn-xs mt-2"
            onClick={() => void chrome.runtime.openOptionsPage()}
          >
            前往设置配置模型连接
          </button>
        )}

        <div className="copilot-scenarios" aria-label="快捷场景">
          {SCENARIO_SHORTCUTS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className="copilot-scenario-btn"
              disabled={busy || !readyToGenerate}
              onClick={() => onQuickGenerate(id)}
            >
              <Icon size={13} aria-hidden />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return (
    <div className="copilot">
      <AgentTranscript
        messages={messages}
        tools={tools}
        live={live}
        legacy={legacy}
        checkpoints={checkpoints}
        onRewindCheckpoint={onRewindCheckpoint}
        onEditAndResend={onEditAndResend}
        onJump={onJump}
        emptyState={emptyState}
      >
        {processingText && (messages.length > 0 || tools.length > 0) && (
          <div className="copilot-status-pill" role="status">
            <span className="copilot-tool-spinner" aria-hidden />
            <span>{processingText}</span>
          </div>
        )}

        {recoverableRun && !busy && onResumeRun && onDiscardRun && (
          <section className="copilot-recovery-banner" role="alert" aria-label="断点恢复">
            <div className="copilot-recovery-head">
              <AlertTriangle size={14} aria-hidden />
              <span>
                上次运行在第 {recoverableRun.turns} 步中断
                {recoverableRun.stagedBlockCount > 0
                  ? `（已保留 ${recoverableRun.stagedBlockCount} 个报告模块草稿）`
                  : ''}
                {recoverableRun.errorMessage
                  ? `：${recoverableRun.errorMessage.slice(0, 80)}`
                  : ''}
              </span>
            </div>
            <div className="copilot-recovery-actions">
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => onResumeRun(recoverableRun.runId)}
              >
                <Play size={11} aria-hidden />
                从断点继续
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => onDiscardRun(recoverableRun.runId)}
              >
                <Trash2 size={11} aria-hidden />
                丢弃草稿
              </button>
            </div>
          </section>
        )}

        {!recoverableRun && !busy && onRetryLastFailed && (
          <div className="copilot-retry-row">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onRetryLastFailed}
            >
              <RefreshCw size={11} aria-hidden />
              重试上一轮请求
            </button>
          </div>
        )}

        {reportCard && !busy && (
          <section className="copilot-report-card" aria-label="报告已就绪">
            <div className="copilot-report-card-head">
              <span className="badge badge-success">报告已就绪 · v{reportCard.version}</span>
              <span className="copilot-report-card-blocks">{reportCard.blockCount} 个核心模块</span>
            </div>
            <h3 className="copilot-report-card-title">{reportCard.title}</h3>
            {reportCard.subtitle && (
              <p className="copilot-report-card-sub">{reportCard.subtitle}</p>
            )}
            <div className="copilot-report-card-actions">
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => onJump('report')}
              >
                查看完整报告
                <ArrowRight size={12} aria-hidden />
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={onOpenFullscreen}
              >
                <ExternalLink size={12} aria-hidden />
                新标签页打开
              </button>
              {onCopyAiHandoff && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={onCopyAiHandoff}
                >
                  <Bot size={12} aria-hidden />
                  复制给 AI
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={onDownloadHtml}
              >
                <Download size={12} aria-hidden />
                下载 HTML
              </button>
              {onUndo && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={onUndo}
                  title="撤回本轮 Agent 修改"
                >
                  <RotateCcw size={12} aria-hidden />
                  撤销本轮
                </button>
              )}
            </div>
          </section>
        )}
      </AgentTranscript>

      <div className="copilot-footer">
        {steerNote && (
          <p role="status" className="copilot-steer-note">
            {steerNote}
          </p>
        )}
        {live.liveRun?.followUps && live.liveRun.followUps.length > 0 && (
          <div className="copilot-queue-bar" role="status" aria-label="已排队追问">
            <ListPlus size={12} aria-hidden />
            <span>
              已排队 {live.liveRun.followUps.length} 条追问（本轮完成后自动执行）：
              {live.liveRun.followUps.map((f) => f.text).join(' / ')}
            </span>
          </div>
        )}
        {contextPopoverOpen && contextMeter && (
          <div className="copilot-context-popover" role="region" aria-label="上下文窗口管理">
            <div className="copilot-context-head">
              <strong>上下文窗口占用</strong>
              <span className="copilot-context-nums">
                {formatTokensShort(contextMeter.usedTokens)} / {formatTokensShort(contextMeter.budgetTokens)}
                {' · '}窗口 {formatTokensShort(contextMeter.contextWindow)}
              </span>
            </div>
            <div className="copilot-context-bar" aria-hidden>
              <span
                className="copilot-context-bar-fill"
                data-tone={meterTone}
                style={{ width: `${Math.max(2, meterPercent)}%` }}
              />
            </div>
            <div className="copilot-context-meta">
              <span>当前估算占用 {meterPercent}%（压缩沿用当前主模型）</span>
              {contextMeter.cacheReadTokens && contextMeter.cacheReadTokens > 0 ? (
                <span className="copilot-context-cache">
                  缓存命中 {formatTokensShort(contextMeter.cacheReadTokens)}
                </span>
              ) : null}
            </div>
            {onCompactContext && (
              <div className="copilot-context-actions">
                <input
                  type="text"
                  className="copilot-context-focus-input"
                  placeholder="可选：压缩保留重点（或直接输入 /compact）"
                  value={compactFocus}
                  disabled={busy || contextMeter.compacting || !contextMeter.canCompact}
                  onChange={(event) => setCompactFocus(event.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busy || contextMeter.compacting || !contextMeter.canCompact}
                  onClick={() => {
                    onCompactContext(compactFocus.trim() || undefined);
                    setCompactFocus('');
                    setContextPopoverOpen(false);
                  }}
                >
                  <Minimize2 size={11} aria-hidden />
                  {contextMeter.compacting ? '压缩中…' : '压缩上下文'}
                </button>
              </div>
            )}
          </div>
        )}
        <form className="copilot-composer" onSubmit={submit}>
          <div className="copilot-textarea-slot">
            <textarea
              ref={textarea}
              className="copilot-textarea"
              rows={1}
              aria-label={busy ? '运行中插话纠偏' : '向 Agent 提问或微调报告'}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== 'Enter' ||
                  event.shiftKey ||
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229
                ) {
                  return;
                }
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              placeholder={
                busy
                  ? canSteerNow
                    ? '运行中可输入补充要求，Enter 插话纠偏…'
                    : '转写 / 抽帧完成后可随时插话纠偏…'
                  : '说点什么来生成或微调报告（如“把第 2 步合并”、“语气面向老板汇报”）…'
              }
            />
          </div>
          <div className="copilot-toolbar">
            <label className="copilot-choice copilot-choice-model">
              <Cpu size={12} aria-hidden />
              <select
                className="btn btn-ghost btn-xs"
                aria-label="模型选择"
                value={model.id}
                onChange={(event) => model.onChange(event.target.value)}
              >
                {!model.options.length && <option value="">未配置模型</option>}
                {model.options.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="copilot-choice copilot-choice-template">
              <Sparkles size={12} aria-hidden />
              <select
                className="btn btn-ghost btn-xs"
                aria-label="Skill 角色"
                value={template.id}
                onChange={(event) => template.onChange(event.target.value)}
              >
                {template.options.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <span className="copilot-spacer" aria-hidden />
            {contextMeter && (
              <button
                type="button"
                className="copilot-context-pill"
                data-tone={meterTone}
                aria-expanded={contextPopoverOpen}
                aria-label={`上下文占用 ${meterPercent}%`}
                title={`上下文占用 ${formatTokensShort(contextMeter.usedTokens)} / ${formatTokensShort(contextMeter.budgetTokens)}（点击查看或压缩，也支持输入 /compact）`}
                onClick={() => setContextPopoverOpen((open) => !open)}
              >
                <Gauge size={11} aria-hidden />
                <span>{contextMeter.compacting ? '压缩…' : `${meterPercent}%`}</span>
              </button>
            )}
            {busy && (
              <button type="button" className="btn btn-sm copilot-stop" onClick={onStop}>
                <Square size={11} aria-hidden />
                停止
              </button>
            )}
            {busy ? (
              <>
                {onFollowUp && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!value.trim()}
                    title="加入队列，待本轮完成后自动接着执行"
                    onClick={() => {
                      const msg = value.trim();
                      if (!msg || !onFollowUp(msg)) return;
                      onChange('');
                      setSteerNote('已加入追问队列，本轮完成后将自动继续执行');
                      window.clearTimeout(timer.current);
                      timer.current = window.setTimeout(() => setSteerNote(''), 2500);
                    }}
                  >
                    <ListPlus size={12} aria-hidden />
                    排队
                  </button>
                )}
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={!canSend}
                  title={canSteerNow ? '向运行中的 Agent 插话纠偏' : '转写/抽帧完成后可插话'}
                >
                  <CornerDownLeft size={12} aria-hidden />
                  插话
                </button>
              </>
            ) : (
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={!canSend}
                aria-label="发送"
                title="发送"
              >
                <Send size={12} aria-hidden />
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
