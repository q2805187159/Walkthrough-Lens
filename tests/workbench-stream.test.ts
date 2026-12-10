import { describe, expect, it, vi } from 'vitest';
import { createWorkbenchStreamHandler } from '../src/background/workbenchStream';
import {
  createStreamConnectionManager,
  resumeThinking,
} from '../entrypoints/sidepanel/hooks/useWorkbenchStream';
import {
  WORKBENCH_STREAM_PORT,
  WorkbenchStreamCommandSchema,
  WorkbenchStreamEventSchema,
  type WorkbenchStreamOptions,
} from '../src/shared/workbenchStreamProtocol';

const extensionId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const requestId = '69e8fdd9-6a94-42ee-8ce8-010fc5bab5ef';
const sessionId = '69e8fdd9-6a94-42ee-8ce8-010fc5bab5ee';
const start = {
  type: 'start',
  requestId,
  mode: 'chat',
  payload: { sessionId, profileId: 'custom:model', templateId: 'builtin:walkthrough-review', instruction: 'Test' },
};

it('resumes thinking time for a subsequent reasoning round without counting tool execution', () => {
  const first = resumeThinking({}, 100);
  expect(first).toMatchObject({ thinkingStartedAt: 100, thinkingElapsedMs: 0 });
  const next = resumeThinking({ ...first, thinkingEndedAt: 350 }, 1500);
  expect(next).toEqual({ thinkingStartedAt: 1500, thinkingEndedAt: undefined, thinkingElapsedMs: 250 });
  expect(resumeThinking(next, 1600)).toEqual(next);
});

function fakePort(senderUrl = 'chrome-extension://' + extensionId + '/sidepanel.html') {
  let message: ((raw: unknown) => void) | undefined;
  let disconnect: (() => void) | undefined;
  const postMessage = vi.fn();
  const port = {
    name: WORKBENCH_STREAM_PORT,
    sender: { id: extensionId, url: senderUrl },
    postMessage,
    onMessage: { addListener(listener: (raw: unknown) => void) { message = listener; } },
    onDisconnect: { addListener(listener: () => void) { disconnect = listener; } },
    disconnect: () => disconnect?.(),
  };
  return { port, postMessage, message: (raw: unknown) => message?.(raw) };
}

const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('workbench stream port', () => {
  it('rejects an unexpected sender and malformed start before calling the service', () => {
    const chat = vi.fn();
    const handle = createWorkbenchStreamHandler(extensionId, { organize: vi.fn(), chat });
    const untrusted = fakePort('https://recorded.example/');
    handle(untrusted.port);
    untrusted.message(start);
    const trusted = fakePort();
    handle(trusted.port);
    trusted.message({ ...start, payload: { ...start.payload, sessionId: 'bad' } });
    expect(chat).not.toHaveBeenCalled();
  });

  it('publishes correlated progress and one terminal result and rejects replay on the same port', async () => {
    const chat = vi.fn(async (_payload: unknown, options: WorkbenchStreamOptions) => {
      options.emit?.({ type: 'text_delta', delta: '部分' });
      return { ok: true, view: 'chat' };
    });
    const connection = fakePort();
    createWorkbenchStreamHandler(extensionId, { organize: vi.fn(), chat })(connection.port);
    connection.message(start);
    await flushAsync();
    connection.message(start);
    await flushAsync();
    expect(chat).toHaveBeenCalledOnce();
    expect(connection.postMessage.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({ type: 'status', requestId, sessionId }),
      { type: 'text_delta', delta: '部分', requestId, sessionId },
      { type: 'done', result: { ok: true, view: 'chat' }, requestId, sessionId },
    ]);
  });

  it('aborts only the matching request and drops all late progress after the terminal event', async () => {
    let signal: AbortSignal | undefined;
    const chat = vi.fn(async (_payload: unknown, options: WorkbenchStreamOptions) => {
      signal = options.signal;
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
      options.emit?.({ type: 'text_delta', delta: 'late' });
      return { ok: true, view: 'chat' };
    });
    const connection = fakePort();
    createWorkbenchStreamHandler(extensionId, { organize: vi.fn(), chat })(connection.port);
    connection.message(start);
    await flushAsync();
    connection.message({ type: 'abort', requestId: sessionId });
    expect(signal?.aborted).toBe(false);
    connection.message({ type: 'abort', requestId });
    await flushAsync();
    expect(signal?.aborted).toBe(true);
    expect(connection.postMessage.mock.calls.map(([event]) => event.type)).toEqual(['status', 'error']);
    expect(connection.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ cancelled: true }));
  });

  it('cancels model work and suppresses output when the port disconnects', async () => {
    let signal: AbortSignal | undefined;
    const chat = vi.fn(async (_payload: unknown, options: WorkbenchStreamOptions) => {
      signal = options.signal;
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
      options.emit?.({ type: 'text_delta', delta: 'late' });
      return { ok: true, view: 'chat' };
    });
    const connection = fakePort();
    createWorkbenchStreamHandler(extensionId, { organize: vi.fn(), chat })(connection.port);
    connection.message(start);
    await flushAsync();
    connection.port.disconnect();
    await flushAsync();
    expect(signal?.aborted).toBe(true);
    expect(connection.postMessage).toHaveBeenCalledTimes(1);
  });

  it('relays a steer command to the running service and never starts a second request', async () => {
    const steer = vi.fn();
    const chat = vi.fn(async (_payload: unknown, options: WorkbenchStreamOptions) => {
      await new Promise<void>((resolve) => options.signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: true, view: 'chat' };
    });
    const connection = fakePort();
    createWorkbenchStreamHandler(extensionId, { organize: vi.fn(), chat, steer })(connection.port);
    connection.message(start);
    await flushAsync();
    connection.message({ type: 'steer', requestId, message: '只保留阻断问题' });
    // An unrelated request id must not be steered, and a steer never counts as a start.
    connection.message({ type: 'steer', requestId: sessionId, message: 'wrong request' });
    await flushAsync();
    expect(steer).toHaveBeenCalledTimes(1);
    expect(steer).toHaveBeenCalledWith(requestId, '只保留阻断问题');
    expect(chat).toHaveBeenCalledOnce();
    // Steering must not publish a terminal event; the run keeps going.
    expect(connection.postMessage.mock.calls.map(([event]) => event.type)).toEqual(['status']);
    connection.message({ type: 'abort', requestId });
    await flushAsync();
  });

  it('validates records_changed and agent_end events and the steer command through the schemas', () => {
    const correlation = { requestId, sessionId };
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'records_changed', items: 2, documents: 0, ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'agent_end', stopReason: 'aborted', ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'agent_end', stopReason: 'bogus', ...correlation }).success).toBe(false);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'tool_start', tool: 'create_item', toolCallId: 'c1', args: { title: 'x' }, ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'tool_done', tool: 'request_extra_frame', toolCallId: 'c2', image: { data: 'AAAA', mimeType: 'image/webp' }, ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'tool_done', tool: 'request_extra_frame', toolCallId: 'c2', image: { data: 1 }, ...correlation }).success).toBe(false);
    expect(WorkbenchStreamCommandSchema.safeParse({ type: 'steer', requestId, message: '插话' }).success).toBe(true);
    expect(WorkbenchStreamCommandSchema.safeParse({ type: 'steer', requestId, message: '' }).success).toBe(false);
  });

  it('validates run_started, subturn_start, subturn_end, steer_accepted, and tool_done.durationMs through schemas', () => {
    const correlation = { requestId, sessionId };
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'run_started', userDisplayText: '生成「智能识别」报告', ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'subturn_start', turnIndex: 1, ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'subturn_end', turnIndex: 1, hasToolCalls: true, ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'steer_accepted', message: '补充要求', ...correlation }).success).toBe(true);
    expect(WorkbenchStreamEventSchema.safeParse({ type: 'tool_done', tool: 'init_report', toolCallId: 'c1', durationMs: 340, ...correlation }).success).toBe(true);
  });

  it('emits steer_accepted only when service.steer returns true', async () => {
    const steer = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const chat = vi.fn(async (_payload: unknown, options: WorkbenchStreamOptions) => {
      await new Promise<void>((resolve) => options.signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: true, view: 'chat' };
    });
    const connection = fakePort();
    createWorkbenchStreamHandler(extensionId, { organize: vi.fn(), chat, steer })(connection.port);
    connection.message(start);
    await flushAsync();
    connection.message({ type: 'steer', requestId, message: '采纳这条' });
    connection.message({ type: 'steer', requestId, message: '拒绝这条' });
    await flushAsync();
    const steerEvents = connection.postMessage.mock.calls
      .map(([e]) => e)
      .filter((e) => e.type === 'steer_accepted');
    expect(steerEvents).toEqual([
      { type: 'steer_accepted', message: '采纳这条', requestId, sessionId },
    ]);
    connection.message({ type: 'abort', requestId });
    await flushAsync();
  });

  it('unconditionally disconnects port and clears heartbeat timer on unmount/dispose, and resets currentTurnText on subturn_start', async () => {
    vi.useFakeTimers();
    try {
      let onMsg: ((raw: unknown) => void) | undefined;
      const postMessage = vi.fn();
      const disconnect = vi.fn();
      const port = {
        name: WORKBENCH_STREAM_PORT,
        postMessage,
        disconnect,
        onMessage: {
          addListener: (fn: (raw: unknown) => void) => { onMsg = fn; },
          removeListener: vi.fn(),
        },
        onDisconnect: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      };
      const updates: Array<{ currentTurnText: string; active: boolean; stopReason?: string }> = [];
      const manager = createStreamConnectionManager({
        sessionId,
        connect: () => port as unknown as chrome.runtime.Port,
        setIntervalFn: (fn, ms) => Number(setInterval(fn, ms)),
        clearIntervalFn: (id) => clearInterval(id),
        onUpdate: (progress) => {
          updates.push({
            currentTurnText: progress.liveRun?.currentTurnText ?? progress.text,
            active: progress.active,
            stopReason: progress.stopReason,
          });
        },
      });

      const pending = manager.start(
        start as never,
        '生成「智能识别」报告',
      );
      onMsg?.({ type: 'subturn_start', turnIndex: 1, requestId, sessionId });
      onMsg?.({ type: 'text_delta', delta: '...', requestId, sessionId });
      onMsg?.({ type: 'subturn_end', turnIndex: 1, hasToolCalls: true, requestId, sessionId });
      expect(updates.at(-1)?.currentTurnText).toBe('');

      onMsg?.({ type: 'subturn_start', turnIndex: 2, requestId, sessionId });
      onMsg?.({ type: 'text_delta', delta: '最终结论', requestId, sessionId });
      expect(updates.at(-1)?.currentTurnText).toBe('最终结论');

      // Advance heartbeat once -> heartbeat sent
      vi.advanceTimersByTime(15_000);
      expect(postMessage).toHaveBeenCalledWith({ type: 'heartbeat', requestId });

      // Unmount dispose MUST unconditionally disconnect and stop heartbeats
      manager.dispose();
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(disconnect).toHaveBeenCalledTimes(1);

      const postCountAfterDispose = postMessage.mock.calls.length;
      vi.advanceTimersByTime(60_000);
      expect(postMessage.mock.calls.length).toBe(postCountAfterDispose);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears partial open thinking step on retry_scheduled(resetPartial) and auto-reattaches on transient port disconnect', async () => {
    vi.useFakeTimers();
    try {
      const listeners1: { msg?: (raw: unknown) => void; disc?: () => void } = {};
      const listeners2: { msg?: (raw: unknown) => void; disc?: () => void } = {};
      const post1 = vi.fn();
      const post2 = vi.fn();
      let connectCount = 0;

      const makeClientPort = (
        postMessage: ReturnType<typeof vi.fn>,
        slot: { msg?: (raw: unknown) => void; disc?: () => void },
      ) =>
        ({
          name: WORKBENCH_STREAM_PORT,
          postMessage,
          disconnect: vi.fn(),
          onMessage: {
            addListener: (fn: (raw: unknown) => void) => { slot.msg = fn; },
            removeListener: vi.fn(),
          },
          onDisconnect: {
            addListener: (fn: () => void) => { slot.disc = fn; },
            removeListener: vi.fn(),
          },
        }) as unknown as chrome.runtime.Port;

      let latestProgress: { active: boolean; message: string; stepsCount: number; retryCount: number } = {
        active: false,
        message: '',
        stepsCount: 0,
        retryCount: 0,
      };
      const manager = createStreamConnectionManager({
        sessionId,
        connect: () => {
          connectCount += 1;
          return connectCount === 1
            ? makeClientPort(post1, listeners1)
            : makeClientPort(post2, listeners2);
        },
        setIntervalFn: (fn, ms) => Number(setInterval(fn, ms)),
        clearIntervalFn: (id) => clearInterval(id),
        onUpdate: (progress) => {
          latestProgress = {
            active: progress.active,
            message: progress.message,
            stepsCount: progress.liveRun?.steps.length ?? 0,
            retryCount: progress.liveRun?.retryCount ?? 0,
          };
        },
      });

      const pending = manager.start(start as never, '生成报告');
      listeners1.msg?.({ type: 'subturn_start', turnIndex: 1, requestId, sessionId });
      listeners1.msg?.({ type: 'reasoning_delta', delta: '半截思考', requestId, sessionId });
      expect(latestProgress.stepsCount).toBe(1);

      // retry_scheduled with resetPartial drops the half-baked open thinking step cleanly
      listeners1.msg?.({
        type: 'retry_scheduled',
        attempt: 1,
        maxRetries: 5,
        delayMs: 1500,
        reason: '模型流式响应超时',
        resetPartial: true,
        requestId,
        sessionId,
      });
      expect(latestProgress.stepsCount).toBe(0);
      expect(latestProgress.retryCount).toBe(1);
      expect(latestProgress.message).toContain('1/5');

      // Unexpected port disconnect -> MUST auto-reattach instead of immediately failing!
      listeners1.disc?.();
      await vi.advanceTimersByTimeAsync(400);
      expect(connectCount).toBe(2);
      expect(post2).toHaveBeenCalledWith({ type: 'attach', sessionId });
      expect(latestProgress.active).toBe(true);

      // Reattached port receives attached + done
      listeners2.msg?.({ type: 'attached', active: true, mode: 'chat', requestId, sessionId });
      listeners2.msg?.({ type: 'done', result: { ok: true, view: 'document' }, requestId, sessionId });

      const result = await pending;
      expect(result).toEqual({ ok: true, view: 'document' });
      expect(latestProgress.active).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
