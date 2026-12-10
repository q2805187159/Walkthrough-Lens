import { useEffect, useRef, useState } from 'react';
import type { WorkbenchResponse } from '../../../src/shared/analysisProtocol';
import {
  WORKBENCH_STREAM_HEARTBEAT_MS,
  WORKBENCH_STREAM_PORT,
  WorkbenchStreamEventSchema,
  type PipelineStage,
  type WorkbenchStreamStart,
} from '../../../src/shared/workbenchStreamProtocol';

export interface ToolProgress {
  id: string;
  name: string;
  done: boolean;
  /** Input summary captured on `tool_start` (e.g. the item title). */
  args?: Record<string, unknown>;
  /** Thumbnail of a frame extracted by `request_extra_frame`, delivered on `tool_done`. */
  image?: { data: string; mimeType: string };
  error?: string;
  durationMs?: number;
  aborted?: boolean;
}

export interface LiveRunStep {
  id: string;
  kind: 'thinking' | 'tool';
  text?: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  toolName?: string;
  args?: Record<string, unknown>;
  done?: boolean;
  aborted?: boolean;
  error?: string;
  image?: { data: string; mimeType: string };
}

export interface RunUsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  totalTokens: number;
}

export interface ContextUsageSnapshot {
  usedTokens: number;
  budgetTokens: number;
  contextWindow: number;
  ratio: number;
  imageCount: number;
  cacheReadTokens: number;
}

export interface CompactionNotice {
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  mode: 'auto' | 'manual';
  summary: string;
}

export interface LiveRunState {
  requestId: string;
  userDisplayText: string;
  startedAt: number;
  endedAt?: number;
  active: boolean;
  canSteer: boolean;
  stage?: PipelineStage;
  message: string;
  steps: LiveRunStep[];
  /** 仅保存当前子轮正在流出的正文；每次 subturn_start 强制归零，绝不跨轮累加！ */
  currentTurnText: string;
  /** 若有插话，按时间记入队列以便流式期间就可见 */
  steers: Array<{ id: string; text: string }>;
  /** 运行中排队的后续追问（本轮完成后自动执行） */
  followUps?: Array<{ id: string; text: string }>;
  /** 累计实测 Token 用量 */
  usage?: RunUsageTotals;
  /** 当前上下文窗口占用快照 */
  contextUsage?: ContextUsageSnapshot;
  /** 最近一次上下文压缩记录 */
  lastCompaction?: CompactionNotice;
  /** 同模型自动重试次数 */
  retryCount?: number;
  stopReason?: 'stop' | 'aborted' | 'error';
}

interface ThinkingTiming {
  thinkingStartedAt?: number;
  thinkingEndedAt?: number;
  thinkingElapsedMs?: number;
}

export function resumeThinking(
  { thinkingStartedAt, thinkingEndedAt, thinkingElapsedMs = 0 }: ThinkingTiming,
  now: number,
): ThinkingTiming {
  if (thinkingEndedAt === undefined) {
    return { thinkingStartedAt: thinkingStartedAt ?? now, thinkingElapsedMs };
  }
  const completedMs =
    thinkingStartedAt === undefined ? 0 : Math.max(0, thinkingEndedAt - thinkingStartedAt);
  return {
    thinkingStartedAt: now,
    thinkingEndedAt: undefined,
    thinkingElapsedMs: thinkingElapsedMs + completedMs,
  };
}

export interface StreamProgress extends ThinkingTiming {
  requestId?: string;
  active: boolean;
  message: string;
  text: string;
  reasoning: string;
  tools: ToolProgress[];
  stage?: PipelineStage;
  tier?: string;
  /** Live record counts pushed by `records_changed` */
  counts: { items: number; documents: number };
  contextUsage?: ContextUsageSnapshot;
  lastCompaction?: CompactionNotice;
  stopReason?: 'stop' | 'aborted' | 'error';
  liveRun?: LiveRunState;
}

const idle: StreamProgress = {
  active: false,
  message: '',
  text: '',
  reasoning: '',
  tools: [],
  counts: { items: 0, documents: 0 },
  liveRun: undefined,
};
const disconnected: WorkbenchResponse = { ok: false, error: '工作台连接已断开，请重试' };

function closeOpenThinkingSteps(steps: LiveRunStep[], now: number): LiveRunStep[] {
  let changed = false;
  const next = steps.map((step) => {
    if (step.kind === 'thinking' && step.endedAt === undefined) {
      changed = true;
      return {
        ...step,
        endedAt: now,
        durationMs: Math.max(0, now - step.startedAt),
      };
    }
    return step;
  });
  return changed ? next : steps;
}

function dropOpenThinkingSteps(steps: LiveRunStep[]): LiveRunStep[] {
  const filtered = steps.filter((step) => !(step.kind === 'thinking' && step.endedAt === undefined));
  return filtered.length === steps.length ? steps : filtered;
}

export interface StreamConnectionManagerOptions {
  sessionId: string;
  connect: () => chrome.runtime.Port;
  setIntervalFn: (fn: () => void, ms: number) => number;
  clearIntervalFn: (id: number) => void;
  onUpdate: (next: StreamProgress) => void;
  onRecordsChanged?: () => void;
}

/**
 * 纯连接管理器：可在 Node 单测中直接驱动验证断连、心跳清理、subturn_start 归零与中止态。
 */
export function createStreamConnectionManager(options: StreamConnectionManagerOptions) {
  let state: StreamProgress = idle;
  let active: { id: string; port: chrome.runtime.Port; finish: (result: WorkbenchResponse, cancelled?: boolean) => void } | null = null;
  let thinkingSeq = 0;
  let steerSeq = 0;

  function update(updater: (prev: StreamProgress) => StreamProgress) {
    state = updater(state);
    options.onUpdate(state);
  }

  function start(
    input: WorkbenchStreamStart,
    initialUserDisplayText?: string,
  ): Promise<WorkbenchResponse> {
    if (active) return Promise.resolve({ ok: false, error: '已有工作台请求正在运行' });
    const port = options.connect();
    const startedAt = Date.now();
    const initialUser =
      initialUserDisplayText?.trim() ||
      ('instruction' in input.payload && typeof input.payload.instruction === 'string' && input.payload.instruction.trim()) ||
      '正在准备生成报告';

    const initialLiveRun: LiveRunState = {
      requestId: input.requestId,
      userDisplayText: initialUser,
      startedAt,
      active: true,
      canSteer: false,
      message: '正在连接工作台模型',
      steps: [],
      currentTurnText: '',
      steers: [],
    };
    update(() => ({
      ...idle,
      requestId: input.requestId,
      active: true,
      message: '正在连接工作台模型',
      liveRun: initialLiveRun,
    }));

    return new Promise((resolve) => {
      const toolStarts = new Map<string, number>();
      let currentPort = port;
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
      let reconnectAttempts = 0;
      let userStopped = false;
      const MAX_PORT_RECONNECTS = 2;

      function clearReconnectTimer() {
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
      }

      function detachPortListeners(target: chrome.runtime.Port) {
        target.onMessage.removeListener(message);
        target.onDisconnect.removeListener(onDisconnect);
      }

      function finish(result: WorkbenchResponse, cancelled = false) {
        if (active?.id !== input.requestId) return;
        active = null;
        clearReconnectTimer();
        options.clearIntervalFn(heartbeat);
        detachPortListeners(currentPort);
        try {
          currentPort.disconnect();
        } catch {
          // ignore already disconnected port
        }
        const endedAt = Date.now();
        update((previous) => {
          const finalStopReason: 'stop' | 'aborted' | 'error' = cancelled
            ? 'aborted'
            : previous.stopReason ?? (result.ok ? 'stop' : 'error');
          const abortedRun = finalStopReason === 'aborted';
          const updatedTools = abortedRun
            ? previous.tools.map((tool) => (tool.done ? tool : { ...tool, aborted: true }))
            : previous.tools;
          const prevRun = previous.liveRun;
          const closedSteps = prevRun ? closeOpenThinkingSteps(prevRun.steps, endedAt) : [];
          const nextSteps = abortedRun
            ? closedSteps.map((step) =>
                step.kind === 'tool' && !step.done
                  ? { ...step, aborted: true, endedAt }
                  : step,
              )
            : closedSteps;
          return {
            ...previous,
            active: false,
            thinkingEndedAt: previous.thinkingEndedAt ?? endedAt,
            stopReason: finalStopReason,
            tools: updatedTools,
            liveRun: prevRun
              ? {
                  ...prevRun,
                  active: false,
                  canSteer: false,
                  endedAt,
                  stopReason: finalStopReason,
                  steps: nextSteps,
                }
              : undefined,
          };
        });
        resolve(result);
      }

      function attemptReconnect() {
        if (active?.id !== input.requestId || userStopped) return;
        reconnectAttempts += 1;
        let nextPort: chrome.runtime.Port;
        try {
          nextPort = options.connect();
        } catch {
          if (reconnectAttempts < MAX_PORT_RECONNECTS) {
            reconnectTimer = setTimeout(attemptReconnect, 300);
          } else {
            finish(disconnected);
          }
          return;
        }
        currentPort = nextPort;
        if (active) active.port = nextPort;
        nextPort.onDisconnect.addListener(onDisconnect);
        nextPort.onMessage.addListener(message);
        try {
          nextPort.postMessage({ type: 'attach', sessionId: options.sessionId });
        } catch {
          detachPortListeners(nextPort);
          if (reconnectAttempts < MAX_PORT_RECONNECTS) {
            reconnectTimer = setTimeout(attemptReconnect, 300);
          } else {
            finish(disconnected);
          }
        }
      }

      function onDisconnect() {
        try {
          void globalThis.chrome?.runtime?.lastError;
        } catch {
          // ignore in unit test environment
        }
        if (active?.id !== input.requestId) return;
        detachPortListeners(currentPort);
        if (userStopped || reconnectAttempts >= MAX_PORT_RECONNECTS) {
          finish(disconnected);
          return;
        }
        update((previous) => ({
          ...previous,
          message: '工作台连接波动，正在自动重连后台任务…',
          liveRun: previous.liveRun
            ? { ...previous.liveRun, message: '工作台连接波动，正在自动重连后台任务…' }
            : undefined,
        }));
        clearReconnectTimer();
        reconnectTimer = setTimeout(attemptReconnect, 300);
      }

      function message(raw: unknown) {
        const parsed = WorkbenchStreamEventSchema.safeParse(raw);
        if (!parsed.success) return;
        const event = parsed.data;
        if (event.type === 'attached') {
          if (event.sessionId !== options.sessionId) return;
          if (!event.active) {
            finish(disconnected);
            return;
          }
          reconnectAttempts = 0;
          // Background immediately replays the full event buffer after `attached`;
          // reset accumulators so replayed steps/text are idempotent with zero duplication.
          toolStarts.clear();
          update((previous) => ({
            ...previous,
            text: '',
            reasoning: '',
            tools: [],
            liveRun: previous.liveRun
              ? {
                  ...previous.liveRun,
                  message: '已重新连接到后台运行中的任务',
                  steps: [],
                  currentTurnText: '',
                  steers: [],
                  followUps: [],
                  usage: undefined,
                  retryCount: 0,
                }
              : undefined,
          }));
          return;
        }
        if (event.requestId !== active?.id || event.sessionId !== options.sessionId) return;
        const now = Date.now();

        switch (event.type) {
          case 'done':
            finish(event.result);
            break;
          case 'error':
            finish({ ok: false, error: event.message }, event.cancelled === true);
            break;
          case 'run_started':
            update((previous) => ({
              ...previous,
              liveRun: previous.liveRun
                ? { ...previous.liveRun, userDisplayText: event.userDisplayText }
                : undefined,
            }));
            break;
          case 'subturn_start':
            update((previous) => ({
              ...previous,
              text: '',
              liveRun: previous.liveRun
                ? {
                    ...previous.liveRun,
                    canSteer: true,
                    currentTurnText: '',
                  }
                : undefined,
            }));
            break;
          case 'subturn_end':
            update((previous) => {
              const discardText = event.hasToolCalls;
              return {
                ...previous,
                text: discardText ? '' : previous.text,
                liveRun: previous.liveRun
                  ? {
                      ...previous.liveRun,
                      currentTurnText: discardText ? '' : previous.liveRun.currentTurnText,
                      steps: closeOpenThinkingSteps(previous.liveRun.steps, now),
                    }
                  : undefined,
              };
            });
            break;
          case 'steer_accepted':
            steerSeq += 1;
            update((previous) => ({
              ...previous,
              liveRun: previous.liveRun
                ? {
                    ...previous.liveRun,
                    steers: [
                      ...previous.liveRun.steers,
                      { id: `steer-${steerSeq}`, text: event.message },
                    ],
                  }
                : undefined,
            }));
            break;
          case 'follow_up_accepted':
            steerSeq += 1;
            update((previous) => ({
              ...previous,
              liveRun: previous.liveRun
                ? {
                    ...previous.liveRun,
                    followUps: [
                      ...(previous.liveRun.followUps ?? []),
                      { id: `followup-${steerSeq}`, text: event.message },
                    ],
                  }
                : undefined,
            }));
            break;
          case 'status':
            update((previous) => ({
              ...previous,
              message: event.message,
              stage: event.stage ?? previous.stage,
              tier: event.tier ?? previous.tier,
              liveRun: previous.liveRun
                ? {
                    ...previous.liveRun,
                    message: event.message,
                    stage: event.stage ?? previous.liveRun.stage,
                  }
                : undefined,
            }));
            break;
          case 'text_delta':
            update((previous) => ({
              ...previous,
              text: previous.text + event.delta,
              thinkingEndedAt:
                previous.thinkingStartedAt === undefined
                  ? undefined
                  : previous.thinkingEndedAt ?? now,
              liveRun: previous.liveRun
                ? {
                    ...previous.liveRun,
                    steps: closeOpenThinkingSteps(previous.liveRun.steps, now),
                    currentTurnText: previous.liveRun.currentTurnText + event.delta,
                  }
                : undefined,
            }));
            break;
          case 'reasoning_delta':
            update((previous) => {
              const prevRun = previous.liveRun;
              let nextSteps = prevRun?.steps ?? [];
              if (prevRun) {
                const last = nextSteps[nextSteps.length - 1];
                if (last && last.kind === 'thinking' && last.endedAt === undefined) {
                  nextSteps = [
                    ...nextSteps.slice(0, -1),
                    { ...last, text: (last.text ?? '') + event.delta },
                  ];
                } else {
                  thinkingSeq += 1;
                  nextSteps = [
                    ...nextSteps,
                    {
                      id: `think-${thinkingSeq}`,
                      kind: 'thinking',
                      text: event.delta,
                      startedAt: now,
                    },
                  ];
                }
              }
              return {
                ...previous,
                reasoning: previous.reasoning + event.delta,
                ...resumeThinking(previous, now),
                liveRun: prevRun ? { ...prevRun, steps: nextSteps } : undefined,
              };
            });
            break;
          case 'tool_start':
            toolStarts.set(event.toolCallId, now);
            update((previous) => {
              const prevRun = previous.liveRun;
              const nextSteps: LiveRunStep[] = prevRun
                ? [
                    ...closeOpenThinkingSteps(prevRun.steps, now),
                    {
                      id: event.toolCallId,
                      kind: 'tool',
                      toolName: event.tool,
                      args: event.args,
                      startedAt: now,
                      done: false,
                    },
                  ]
                : [];
              return {
                ...previous,
                thinkingEndedAt:
                  previous.thinkingStartedAt === undefined
                    ? undefined
                    : previous.thinkingEndedAt ?? now,
                tools: [
                  ...previous.tools,
                  { id: event.toolCallId, name: event.tool, done: false, args: event.args },
                ],
                liveRun: prevRun ? { ...prevRun, steps: nextSteps } : undefined,
              };
            });
            break;
          case 'tool_done': {
            const started = toolStarts.get(event.toolCallId);
            const durationMs =
              event.durationMs ??
              (started === undefined ? undefined : Math.max(0, now - started));
            toolStarts.delete(event.toolCallId);
            update((previous) => ({
              ...previous,
              tools: previous.tools.map((tool) =>
                tool.id === event.toolCallId
                  ? {
                      ...tool,
                      done: true,
                      error: event.error,
                      image: event.image ?? tool.image,
                      durationMs,
                    }
                  : tool,
              ),
              liveRun: previous.liveRun
                ? {
                    ...previous.liveRun,
                    steps: previous.liveRun.steps.map((step) =>
                      step.kind === 'tool' && step.id === event.toolCallId
                        ? {
                            ...step,
                            done: true,
                            endedAt: now,
                            durationMs,
                            error: event.error,
                            image: event.image ?? step.image,
                          }
                        : step,
                    ),
                  }
                : undefined,
            }));
            break;
          }
          case 'records_changed':
            update((previous) => ({
              ...previous,
              counts: { items: event.items, documents: event.documents },
            }));
            options.onRecordsChanged?.();
            break;
          case 'retry_scheduled': {
            const waitSec = (event.delayMs / 1000).toFixed(event.delayMs >= 1000 ? 1 : 2);
            const retryMsg = `${event.reason}，${waitSec}s 后自动重试（第 ${event.attempt}/${event.maxRetries} 次）…`;
            update((previous) => ({
              ...previous,
              message: retryMsg,
              text: event.resetPartial ? '' : previous.text,
              liveRun: previous.liveRun
                ? {
                    ...previous.liveRun,
                    message: retryMsg,
                    currentTurnText: event.resetPartial ? '' : previous.liveRun.currentTurnText,
                    steps: event.resetPartial
                      ? dropOpenThinkingSteps(previous.liveRun.steps)
                      : previous.liveRun.steps,
                    retryCount: (previous.liveRun.retryCount ?? 0) + 1,
                  }
                : undefined,
            }));
            break;
          }
          case 'usage_update':
            update((previous) => {
              const prev = previous.liveRun?.usage;
              const nextUsage: RunUsageTotals = {
                input: (prev?.input ?? 0) + event.input,
                output: (prev?.output ?? 0) + event.output,
                cacheRead: (prev?.cacheRead ?? 0) + event.cacheRead,
                totalTokens: (prev?.totalTokens ?? 0) + event.totalTokens,
              };
              return {
                ...previous,
                liveRun: previous.liveRun
                  ? { ...previous.liveRun, usage: nextUsage }
                  : undefined,
              };
            });
            break;
          case 'context_usage': {
            const snapshot: ContextUsageSnapshot = {
              usedTokens: event.usedTokens,
              budgetTokens: event.budgetTokens,
              contextWindow: event.contextWindow,
              ratio: event.ratio,
              imageCount: event.imageCount,
              cacheReadTokens: event.cacheReadTokens,
            };
            update((previous) => ({
              ...previous,
              contextUsage: snapshot,
              liveRun: previous.liveRun
                ? { ...previous.liveRun, contextUsage: snapshot }
                : undefined,
            }));
            break;
          }
          case 'context_compacted': {
            const notice: CompactionNotice = {
              beforeTokens: event.beforeTokens,
              afterTokens: event.afterTokens,
              savedTokens: event.savedTokens,
              mode: event.mode,
              summary: event.summary,
            };
            const savedK =
              event.savedTokens >= 1_000
                ? `${(event.savedTokens / 1_000).toFixed(1)}K`
                : `${event.savedTokens}`;
            const statusText = `已完成${event.mode === 'auto' ? '自动' : '手动'}上下文压缩（节省约 ${savedK} tokens）`;
            update((previous) => ({
              ...previous,
              message: statusText,
              lastCompaction: notice,
              liveRun: previous.liveRun
                ? { ...previous.liveRun, message: statusText, lastCompaction: notice }
                : undefined,
            }));
            break;
          }
          case 'agent_end':
            update((previous) => ({
              ...previous,
              stopReason: event.stopReason,
              liveRun: previous.liveRun
                ? { ...previous.liveRun, stopReason: event.stopReason }
                : undefined,
            }));
            break;
        }
      }

      function send(command: unknown) {
        if (active?.id !== input.requestId || reconnectTimer !== undefined) return;
        try {
          currentPort.postMessage(command);
        } catch {
          onDisconnect();
        }
      }

      const heartbeat = options.setIntervalFn(
        () => send({ type: 'heartbeat', requestId: input.requestId }),
        WORKBENCH_STREAM_HEARTBEAT_MS,
      );
      active = {
        id: input.requestId,
        port,
        finish: (result, cancelled) => {
          userStopped = true;
          finish(result, cancelled);
        },
      };
      port.onDisconnect.addListener(onDisconnect);
      port.onMessage.addListener(message);
      send(input);
    });
  }

  function stop() {
    const request = active;
    if (!request) return;
    try {
      request.port.postMessage({ type: 'abort', requestId: request.id });
      update((previous) => ({
        ...previous,
        message: '正在停止生成',
        liveRun: previous.liveRun ? { ...previous.liveRun, message: '正在停止生成' } : undefined,
      }));
    } catch {
      request.finish(disconnected, true);
    }
  }

  function steer(message: string): boolean {
    const request = active;
    if (!request || !state.liveRun?.canSteer) return false;
    try {
      request.port.postMessage({ type: 'steer', requestId: request.id, message });
      return true;
    } catch {
      request.finish(disconnected);
      return false;
    }
  }

  function followUp(message: string): boolean {
    const request = active;
    if (!request || !state.active) return false;
    try {
      request.port.postMessage({ type: 'follow_up', requestId: request.id, message });
      return true;
    } catch {
      request.finish(disconnected);
      return false;
    }
  }

  /** Probes Background for an in-flight detached run for this session and seamlessly reattaches. */
  function attach(): Promise<WorkbenchResponse | undefined> {
    if (active) return Promise.resolve(undefined);
    let port: chrome.runtime.Port;
    try {
      port = options.connect();
    } catch {
      return Promise.resolve(undefined);
    }

    return new Promise((resolve) => {
      let resolvedAttach = false;
      let attachedRequestId: string | undefined;
      let heartbeat: number | undefined;
      const toolStarts = new Map<string, number>();

      const cleanupDetached = () => {
        if (heartbeat !== undefined) options.clearIntervalFn(heartbeat);
        port.onMessage.removeListener(onAttachMessage);
        port.onDisconnect.removeListener(onAttachDisconnect);
        try {
          port.disconnect();
        } catch {
          // ignore
        }
      };

      const finishAttached = (result: WorkbenchResponse, cancelled = false) => {
        if (!attachedRequestId || active?.id !== attachedRequestId) return;
        active = null;
        cleanupDetached();
        const endedAt = Date.now();
        update((previous) => {
          const finalStopReason: 'stop' | 'aborted' | 'error' = cancelled
            ? 'aborted'
            : previous.stopReason ?? (result.ok ? 'stop' : 'error');
          return {
            ...previous,
            active: false,
            stopReason: finalStopReason,
            liveRun: previous.liveRun
              ? {
                  ...previous.liveRun,
                  active: false,
                  canSteer: false,
                  endedAt,
                  stopReason: finalStopReason,
                  steps: closeOpenThinkingSteps(previous.liveRun.steps, endedAt),
                }
              : undefined,
          };
        });
        resolve(result);
      };

      const onAttachDisconnect = () => {
        if (!resolvedAttach) {
          resolvedAttach = true;
          cleanupDetached();
          resolve(undefined);
          return;
        }
        finishAttached(disconnected);
      };

      const onAttachMessage = (raw: unknown) => {
        const parsed = WorkbenchStreamEventSchema.safeParse(raw);
        if (!parsed.success) return;
        const event = parsed.data;
        if (event.sessionId !== options.sessionId) return;
        const now = Date.now();

        if (event.type === 'attached') {
          resolvedAttach = true;
          if (!event.active) {
            cleanupDetached();
            resolve(undefined);
            return;
          }
          attachedRequestId = event.requestId;
          const resumedRun: LiveRunState = {
            requestId: event.requestId,
            userDisplayText: '已重新接管运行中的任务',
            startedAt: now,
            active: true,
            canSteer: true,
            message: '已重新连接到后台运行中的 Agent…',
            steps: [],
            currentTurnText: '',
            steers: [],
          };
          update(() => ({
            ...idle,
            requestId: event.requestId,
            active: true,
            message: resumedRun.message,
            liveRun: resumedRun,
          }));
          heartbeat = options.setIntervalFn(() => {
            try {
              port.postMessage({ type: 'heartbeat', requestId: event.requestId });
            } catch {
              finishAttached(disconnected);
            }
          }, WORKBENCH_STREAM_HEARTBEAT_MS);
          active = { id: event.requestId, port, finish: finishAttached };
          return;
        }

        if (!attachedRequestId || event.requestId !== attachedRequestId) return;
        switch (event.type) {
          case 'done':
            finishAttached(event.result);
            break;
          case 'error':
            finishAttached({ ok: false, error: event.message }, event.cancelled === true);
            break;
          case 'run_started':
            update((prev) => ({
              ...prev,
              liveRun: prev.liveRun ? { ...prev.liveRun, userDisplayText: event.userDisplayText } : undefined,
            }));
            break;
          case 'status':
            update((prev) => ({
              ...prev,
              message: event.message,
              stage: event.stage ?? prev.stage,
              liveRun: prev.liveRun ? { ...prev.liveRun, message: event.message } : undefined,
            }));
            break;
          case 'subturn_start':
            update((prev) => ({
              ...prev,
              text: '',
              liveRun: prev.liveRun ? { ...prev.liveRun, canSteer: true, currentTurnText: '' } : undefined,
            }));
            break;
          case 'subturn_end':
            update((prev) => ({
              ...prev,
              text: event.hasToolCalls ? '' : prev.text,
              liveRun: prev.liveRun
                ? {
                    ...prev.liveRun,
                    currentTurnText: event.hasToolCalls ? '' : prev.liveRun.currentTurnText,
                    steps: closeOpenThinkingSteps(prev.liveRun.steps, now),
                  }
                : undefined,
            }));
            break;
          case 'text_delta':
            update((prev) => ({
              ...prev,
              text: prev.text + event.delta,
              liveRun: prev.liveRun
                ? { ...prev.liveRun, currentTurnText: prev.liveRun.currentTurnText + event.delta }
                : undefined,
            }));
            break;
          case 'tool_start':
            toolStarts.set(event.toolCallId, now);
            update((prev) => ({
              ...prev,
              tools: [...prev.tools, { id: event.toolCallId, name: event.tool, done: false, args: event.args }],
              liveRun: prev.liveRun
                ? {
                    ...prev.liveRun,
                    steps: [
                      ...prev.liveRun.steps,
                      { id: event.toolCallId, kind: 'tool', toolName: event.tool, args: event.args, startedAt: now, done: false },
                    ],
                  }
                : undefined,
            }));
            break;
          case 'tool_done': {
            const started = toolStarts.get(event.toolCallId);
            const durationMs = event.durationMs ?? (started === undefined ? undefined : Math.max(0, now - started));
            toolStarts.delete(event.toolCallId);
            update((prev) => ({
              ...prev,
              tools: prev.tools.map((t) => (t.id === event.toolCallId ? { ...t, done: true, error: event.error, durationMs } : t)),
              liveRun: prev.liveRun
                ? {
                    ...prev.liveRun,
                    steps: prev.liveRun.steps.map((s) =>
                      s.kind === 'tool' && s.id === event.toolCallId
                        ? { ...s, done: true, endedAt: now, durationMs, error: event.error }
                        : s,
                    ),
                  }
                : undefined,
            }));
            break;
          }
          case 'retry_scheduled': {
            const waitSec = (event.delayMs / 1000).toFixed(event.delayMs >= 1000 ? 1 : 2);
            const retryMsg = `${event.reason}，${waitSec}s 后自动重试（第 ${event.attempt}/${event.maxRetries} 次）…`;
            update((prev) => ({
              ...prev,
              message: retryMsg,
              text: event.resetPartial ? '' : prev.text,
              liveRun: prev.liveRun
                ? {
                    ...prev.liveRun,
                    message: retryMsg,
                    currentTurnText: event.resetPartial ? '' : prev.liveRun.currentTurnText,
                    steps: event.resetPartial
                      ? dropOpenThinkingSteps(prev.liveRun.steps)
                      : prev.liveRun.steps,
                    retryCount: (prev.liveRun.retryCount ?? 0) + 1,
                  }
                : undefined,
            }));
            break;
          }
          case 'follow_up_accepted':
            steerSeq += 1;
            update((prev) => ({
              ...prev,
              liveRun: prev.liveRun
                ? {
                    ...prev.liveRun,
                    followUps: [...(prev.liveRun.followUps ?? []), { id: `followup-${steerSeq}`, text: event.message }],
                  }
                : undefined,
            }));
            break;
          default:
            break;
        }
      };

      port.onMessage.addListener(onAttachMessage);
      port.onDisconnect.addListener(onAttachDisconnect);
      try {
        port.postMessage({ type: 'attach', sessionId: options.sessionId });
      } catch {
        cleanupDetached();
        resolve(undefined);
      }
    });
  }

  function clear() {
    update(() => idle);
  }

  function dispose() {
    active?.finish(disconnected);
  }

  return { start, stop, steer, followUp, attach, clear, dispose };
}

export function useWorkbenchStream(sessionId: string, onRecordsChanged?: () => void) {
  const [scoped, setScoped] = useState<{ sessionId: string; progress: StreamProgress }>({
    sessionId,
    progress: idle,
  });
  const onRecordsChangedRef = useRef(onRecordsChanged);
  const managerRef = useRef<{
    sessionId: string;
    instance: ReturnType<typeof createStreamConnectionManager>;
  } | null>(null);

  useEffect(() => {
    onRecordsChangedRef.current = onRecordsChanged;
  }, [onRecordsChanged]);

  // 无条件卸载清理 & 会话切换清理：彻底消除切回会话列表端口与 15s 心跳泄漏
  useEffect(() => {
    return () => {
      if (managerRef.current?.sessionId === sessionId) {
        managerRef.current.instance.dispose();
        managerRef.current = null;
      }
    };
  }, [sessionId]);

  function getManager() {
    if (managerRef.current && managerRef.current.sessionId === sessionId) {
      return managerRef.current.instance;
    }
    managerRef.current?.instance.dispose();
    const instance = createStreamConnectionManager({
      sessionId,
      connect: () => chrome.runtime.connect({ name: WORKBENCH_STREAM_PORT }),
      setIntervalFn: (fn, ms) => window.setInterval(fn, ms),
      clearIntervalFn: (id) => window.clearInterval(id),
      onUpdate: (next) => setScoped({ sessionId, progress: next }),
      onRecordsChanged: () => onRecordsChangedRef.current?.(),
    });
    managerRef.current = { sessionId, instance };
    return instance;
  }

  const progress = scoped.sessionId === sessionId ? scoped.progress : idle;

  return {
    progress,
    start: (input: WorkbenchStreamStart, userDisplayText?: string) =>
      getManager().start(input, userDisplayText),
    stop: () => managerRef.current?.instance.stop(),
    steer: (message: string) => managerRef.current?.instance.steer(message) ?? false,
    followUp: (message: string) => managerRef.current?.instance.followUp(message) ?? false,
    attach: () => getManager().attach(),
    clear: () => {
      managerRef.current?.instance.clear();
      setScoped({ sessionId, progress: idle });
    },
  };
}
