import { WorkbenchResponseSchema } from '../shared/analysisProtocol';
import {
  WORKBENCH_STREAM_PORT,
  WorkbenchStreamCommandSchema,
  type WorkbenchStreamEvent,
  type WorkbenchStreamOptions,
  type WorkbenchStreamUpdate,
} from '../shared/workbenchStreamProtocol';

type StreamOperation = (payload: unknown, options: WorkbenchStreamOptions) => Promise<unknown>;
type WorkbenchStreamService = Record<'organize' | 'chat', StreamOperation> & {
  pipeline?: StreamOperation;
  resume?: StreamOperation;
  /** Receives a mid-run steering message for the active request; returns true when accepted by the active agent. */
  steer?: (requestId: string, message: string) => boolean | void;
  /** Queues a follow-up message to execute after the current run would otherwise stop. */
  followUp?: (requestId: string, message: string) => boolean | void;
};

type WorkbenchPort = Pick<chrome.runtime.Port, 'name' | 'sender' | 'postMessage' | 'disconnect'> & {
  onMessage: Pick<chrome.runtime.Port['onMessage'], 'addListener'> &
    Partial<Pick<chrome.runtime.Port['onMessage'], 'removeListener'>>;
  onDisconnect: Pick<chrome.runtime.Port['onDisconnect'], 'addListener'> &
    Partial<Pick<chrome.runtime.Port['onDisconnect'], 'removeListener'>>;
};

export interface WorkbenchStreamHandlerOptions {
  /**
   * Grace window (ms) to keep a background Agent run alive after Side Panel disconnects,
   * buffering live events so a reopened Side Panel can seamlessly reattach.
   * Defaults to 0 (immediate cancel on disconnect) unless explicitly configured (e.g. 45_000 in SW).
   */
  orphanGraceMs?: number;
}

const MAX_BUFFERED_EVENTS = 500;

interface ActiveRunEntry {
  requestId: string;
  sessionId: string;
  mode: string;
  controller: AbortController;
  port: WorkbenchPort | null;
  buffer: WorkbenchStreamEvent[];
  ended: boolean;
  orphanTimer?: ReturnType<typeof setTimeout>;
}

export function createWorkbenchStreamHandler(
  extensionId: string,
  service: WorkbenchStreamService,
  options: WorkbenchStreamHandlerOptions = {},
) {
  const orphanGraceMs = Math.max(0, options.orphanGraceMs ?? 0);
  const activeRunsBySession = new Map<string, ActiveRunEntry>();

  return (port: WorkbenchPort): void => {
    if (port.name !== WORKBENCH_STREAM_PORT) return;
    const panel = 'chrome-extension://' + extensionId + '/sidepanel.html';
    if (port.sender?.id !== extensionId || port.sender.url !== panel) {
      port.disconnect();
      return;
    }

    let boundRun: ActiveRunEntry | undefined;
    let portClosed = false;

    function pushEvent(run: ActiveRunEntry, event: WorkbenchStreamEvent) {
      run.buffer.push(event);
      if (run.buffer.length > MAX_BUFFERED_EVENTS) {
        run.buffer.splice(0, run.buffer.length - MAX_BUFFERED_EVENTS);
      }
      if (!run.port) return;
      try {
        run.port.postMessage(event);
      } catch {
        detachPortFromRun(run);
      }
    }

    function finalizeRun(run: ActiveRunEntry, event: WorkbenchStreamEvent) {
      if (run.ended) return;
      run.ended = true;
      if (run.orphanTimer !== undefined) {
        clearTimeout(run.orphanTimer);
        run.orphanTimer = undefined;
      }
      pushEvent(run, event);
      if (activeRunsBySession.get(run.sessionId) === run) {
        activeRunsBySession.delete(run.sessionId);
      }
    }

    function detachPortFromRun(run: ActiveRunEntry) {
      if (run.port === port) {
        run.port = null;
      }
      if (run.ended) return;
      if (orphanGraceMs <= 0) {
        run.ended = true;
        run.controller.abort();
        if (activeRunsBySession.get(run.sessionId) === run) {
          activeRunsBySession.delete(run.sessionId);
        }
        return;
      }
      if (run.orphanTimer === undefined) {
        run.orphanTimer = setTimeout(() => {
          run.orphanTimer = undefined;
          if (!run.port && !run.ended) {
            run.ended = true;
            run.controller.abort();
            if (activeRunsBySession.get(run.sessionId) === run) {
              activeRunsBySession.delete(run.sessionId);
            }
          }
        }, orphanGraceMs);
      }
    }

    const onMessage = (raw: unknown) => {
      const parsed = WorkbenchStreamCommandSchema.safeParse(raw);
      if (!parsed.success || portClosed) return;
      const command = parsed.data;

      if (command.type === 'heartbeat') return;

      if (command.type === 'attach') {
        const existing = activeRunsBySession.get(command.sessionId);
        if (!existing || existing.ended) {
          try {
            port.postMessage({
              type: 'attached',
              active: false,
              requestId: '00000000-0000-0000-0000-000000000000',
              sessionId: command.sessionId,
            } satisfies WorkbenchStreamEvent);
          } catch {
            // ignore closed port
          }
          return;
        }
        if (existing.orphanTimer !== undefined) {
          clearTimeout(existing.orphanTimer);
          existing.orphanTimer = undefined;
        }
        existing.port = port;
        boundRun = existing;
        try {
          port.postMessage({
            type: 'attached',
            active: true,
            mode: existing.mode,
            requestId: existing.requestId,
            sessionId: existing.sessionId,
          } satisfies WorkbenchStreamEvent);
          for (const buffered of existing.buffer) {
            port.postMessage(buffered);
          }
        } catch {
          detachPortFromRun(existing);
        }
        return;
      }

      if (command.type === 'steer') {
        if (boundRun && !boundRun.ended && command.requestId === boundRun.requestId && service.steer) {
          const accepted = service.steer(command.requestId, command.message);
          if (accepted === true) {
            pushEvent(boundRun, {
              type: 'steer_accepted',
              message: command.message,
              requestId: command.requestId,
              sessionId: boundRun.sessionId,
            });
          }
        }
        return;
      }

      if (command.type === 'follow_up') {
        if (boundRun && !boundRun.ended && command.requestId === boundRun.requestId && service.followUp) {
          const accepted = service.followUp(command.requestId, command.message);
          if (accepted === true) {
            pushEvent(boundRun, {
              type: 'follow_up_accepted',
              message: command.message,
              requestId: command.requestId,
              sessionId: boundRun.sessionId,
            });
          }
        }
        return;
      }

      if (command.type === 'abort') {
        if (boundRun && !boundRun.ended && command.requestId === boundRun.requestId) {
          const run = boundRun;
          run.controller.abort();
          // 给 workbenchAgent 一个微任务窗口发出 agent_end('aborted')，再下发带 cancelled: true 的终态
          queueMicrotask(() => {
            finalizeRun(run, {
              type: 'error',
              requestId: run.requestId,
              sessionId: run.sessionId,
              message: '已停止生成',
              cancelled: true,
            });
          });
        }
        return;
      }

      // `start` command: reject replay on the same port
      if (boundRun) return;
      const correlation = { requestId: command.requestId, sessionId: command.payload.sessionId };
      const run: ActiveRunEntry = {
        requestId: correlation.requestId,
        sessionId: correlation.sessionId,
        mode: command.mode,
        controller: new AbortController(),
        port,
        buffer: [],
        ended: false,
      };
      boundRun = run;
      activeRunsBySession.set(run.sessionId, run);

      const emit = (event: WorkbenchStreamUpdate) => {
        if (run.ended) return;
        if (run.controller.signal.aborted && event.type !== 'agent_end') return;
        pushEvent(run, { ...event, ...correlation });
      };

      emit({ type: 'status', message: '正在准备模型请求' });
      void (async () => {
        try {
          run.controller.signal.throwIfAborted();
          const operation = service[command.mode];
          if (!operation) throw new Error('未配置工作台流水线');
          const output = await operation(command.payload, { signal: run.controller.signal, emit });
          const result = WorkbenchResponseSchema.parse(output);
          if (!result.ok) {
            finalizeRun(run, {
              type: 'error',
              message: result.error,
              ...(run.controller.signal.aborted ? { cancelled: true } : {}),
              ...correlation,
            });
            return;
          }
          finalizeRun(run, { type: 'done', result, ...correlation });
        } catch (error) {
          const message =
            run.controller.signal.aborted
              ? '已停止生成'
              : (command.mode === 'pipeline' || command.mode === 'resume') && error instanceof Error
                ? error.message
                : '模型请求失败，请重试';
          finalizeRun(run, {
            type: 'error',
            message,
            ...(run.controller.signal.aborted ? { cancelled: true } : {}),
            ...correlation,
          });
        }
      })();
    };

    const onDisconnect = () => {
      portClosed = true;
      if (boundRun) detachPortFromRun(boundRun);
      port.onMessage.removeListener?.(onMessage);
      port.onDisconnect.removeListener?.(onDisconnect);
    };

    port.onDisconnect.addListener(onDisconnect);
    port.onMessage.addListener(onMessage);
  };
}
