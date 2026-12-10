import { describe, expect, it, vi } from 'vitest';
import { createRecorderRouter, type RouterDeps } from '../src/background/router';
import { makeEnvelope } from '../src/shared/protocol';
import { makeSnapshot, transition as realTransition } from '../src/state/recorderState';
import { WalkthroughSessionSchema } from '../src/types/schema';

const sid = '0190a5e6-0000-7000-8000-000000000001';

/* ------------------------------ 假件 ------------------------------ */

interface Sent {
  channel: string;
  type: string;
  payload: unknown;
}

function makeDeps() {
  const sent: Sent[] = [];
  const saved: unknown[] = [];
  const createdContexts: unknown[] = [];
  const sessions = new Map<string, { id: string; status: string; durationMs: number; title: string }>();
  const state = { offscreenAlive: false, micGranted: true, engineStatus: null as { sessionId: string; state: string } | null };

  const deps: RouterDeps = {
    saveSnapshot: async (snap) => { saved.push(snap); },
    loadSnapshot: async () => (saved.at(-1) ?? null) as never,
    transition: (s, e) => realTransition(s, e),
    ensureOffscreen: async () => { state.offscreenAlive = true; },
    closeOffscreen: async () => { state.offscreenAlive = false; },
    sendToOffscreen: async (type, payload) => { sent.push({ channel: 'wl/media', type, payload }); },
    sendToPanel: async (type, payload) => { sent.push({ channel: 'wl/panel', type, payload }); },
    onEngineEvent: () => {},
    createSession: async (input) => {
      const s = { id: sid, status: 'recording', durationMs: 0, title: input.outputTemplateId };
      sessions.set(s.id, s);
      createdContexts.push(input.pageContext);
      return s as never;
    },
    finalizeSession: async (id, durationMs) => {
      const s = sessions.get(id);
      if (s) { s.status = 'ready'; s.durationMs = durationMs; }
    },
    cancelSession: async (id) => {
      const s = sessions.get(id);
      if (s) s.status = 'cancelled';
    },
    micBootstrap: async () => {
      if (!state.micGranted) throw new Error('mic denied');
    },
    getEngineStatus: async () => state.engineStatus,
    estimateSalvageDurationMs: async () => 42_000,
    buildPageContext: async () => ({
      url: 'https://example.com/app',
      title: '',
      viewport: { width: 1440, height: 900 },
      userAgent: '',
      frameworkDetected: 'unknown',
    }),
    openPage: async () => {},
  };
  return { deps, sent, saved, sessions, state, createdContexts };
}

/* ------------------------------ 测试 ------------------------------ */

describe('RecorderRouter（wl/panel 命令处理）', () => {
  it('start-session(tab)：用 popup 在手势内传入的 streamId（SW 不调 getMediaStreamId），发 start-tab-capture', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(
      makeEnvelope(
        'wl/panel',
        'start-session',
        { mode: 'tab', outputTemplateId: 'builtin:walkthrough-review', streamId: 'from-popup-456' },
        'r1',
      ),
    );
    expect(d.saved.at(-1)).toMatchObject({ state: 'preparing', sessionId: sid });
    expect(d.state.offscreenAlive).toBe(true);
    const startMsg = d.sent.find((m) => m.type === 'start-tab-capture');
    expect(startMsg).toBeDefined();
    expect((startMsg?.payload as { streamId: string }).streamId).toBe('from-popup-456');
    expect((startMsg?.payload as { sessionId: string }).sessionId).toBe(sid);
  });

  it('start-session(tab) 缺 streamId → 可辨识错误，不卡 preparing', async () => {
    // 真机 bug：SW 经消息转发调 getMediaStreamId 会报「Extension has not been invoked
    // for the current page」——activeTab 只认 popup 内的手势。streamId 必须由 popup 传入，
    // RouterDeps 已不再有 getStreamIdForActiveTab（SW 无法碰 tabCapture）。
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't' }));
    expect(d.saved.at(-1)).toMatchObject({ state: 'failed' });
    expect((d.saved.at(-1) as { detail?: string }).detail).toMatch(/streamId/);
    expect(d.sent.some((m) => m.type === 'start-tab-capture')).toBe(false); // 没发无效命令给引擎
  });

  it('已有活动会话时再次 start-session → 拒绝（不新建会话、不发第二次启动），返回当前会话（真机 bug：Cannot capture a tab with an active stream）', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(
      makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's1' }),
    );
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-started', { sessionId: sid }));
    const sessionsBefore = d.sessions.size;
    const sentBefore = d.sent.length;

    const resp = (await router.handle(
      makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's2' }),
    )) as { state?: string; sessionId?: string; detail?: string };
    // 不新建会话、不发第二次启动命令、状态不变
    expect(d.sessions.size).toBe(sessionsBefore);
    expect(d.sent.length).toBe(sentBefore);
    expect(d.saved.at(-1)).toMatchObject({ state: 'recording', sessionId: sid });
    // 调用方拿到可辨识的「已在录制」信息
    expect(resp?.state).toBe('recording');
    expect(resp?.detail).toMatch(/已在录制|already/i);
  });

  it('上次失败残留（failed 态）后 start-session → 允许重新开始，并先清理残留 offscreen', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(
      makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's1' }),
    );
    await router.handleEngineEvent(
      makeEnvelope('wl/media', 'engine-error', { sessionId: sid, code: 'x', message: 'boom' }),
    );
    expect(d.saved.at(-1)).toMatchObject({ state: 'failed' });

    // failed 后重新开始：合法（状态机允许），且不会因为残留 offscreen 报 active stream
    d.state.offscreenAlive = true; // 模拟上次失败时 offscreen 没关干净
    await router.handle(
      makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's2' }),
    );
    const starts = d.sent.filter((m) => m.type === 'start-tab-capture');
    expect(starts.length).toBe(2);
    expect(d.saved.at(-1)).toMatchObject({ state: 'preparing' });
  });

  it('start-session(screen)：发 start-display-capture（无 streamId，不在手势约束内）', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(
      makeEnvelope('wl/panel', 'start-session', { mode: 'screen', outputTemplateId: 'builtin:free-chat' }, 'r2'),
    );
    expect(d.sent.find((m) => m.type === 'start-display-capture')).toBeDefined();
  });

  it('reopens a context-restricted display picker in a trusted visible tab without creating a second session', async () => {
    const d = makeDeps();
    const openCapturePicker = vi.fn(async () => expect(d.state.offscreenAlive).toBe(false));
    const router = createRecorderRouter({ ...d.deps, openCapturePicker });
    await router.handle(makeEnvelope('wl/panel', 'start-session', {
      mode: 'screen', outputTemplateId: 't', micDeviceId: 'mic-2',
    }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'engine-error', {
      sessionId: sid, code: 'display-context-unavailable', message: 'display not focused',
    }));
    expect(openCapturePicker).toHaveBeenCalledExactlyOnceWith(sid);
    expect(d.saved.at(-1)).toMatchObject({ state: 'preparing', sessionId: sid });
    expect(d.sessions.size).toBe(1);
  });

  it('starts desktop capture directly in a visible document on browsers with a restricted offscreen choice', async () => {
    const d = makeDeps();
    const startVisibleDisplayCapture = vi.fn(async () => undefined);
    const router = createRecorderRouter({ ...d.deps, startVisibleDisplayCapture });
    await router.handle(makeEnvelope('wl/panel', 'start-session', {
      mode: 'screen', outputTemplateId: 't', micDeviceId: 'mic-2',
    }));
    expect(startVisibleDisplayCapture).toHaveBeenCalledExactlyOnceWith({ sessionId: sid, micDeviceId: 'mic-2' });
    expect(d.state.offscreenAlive).toBe(false);
    expect(d.sent.some(({ type }) => type === 'start-display-capture')).toBe(false);
  });

  it('cancels dismissed native selection without opening another chooser', async () => {
    const d = makeDeps();
    const openCapturePicker = vi.fn(async () => undefined);
    const router = createRecorderRouter({ ...d.deps, openCapturePicker });
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'screen', outputTemplateId: 't' }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'engine-error', {
      sessionId: sid, code: 'display-selection-cancelled', message: 'Permission denied',
    }));
    expect(openCapturePicker).not.toHaveBeenCalled();
    expect(d.saved.at(-1)).toMatchObject({ state: 'cancelled', sessionId: sid });
    expect(d.sessions.get(sid)?.status).toBe('cancelled');
    expect(d.state.offscreenAlive).toBe(false);
  });

  it('accepts a same-session finish when the browser ends native screen sharing', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'screen', outputTemplateId: 't' }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-started', { sessionId: sid }));
    const end = makeEnvelope('wl/media', 'recording-finished', { sessionId: sid, durationMs: 8600, chunkCount: 2 });
    await router.handleEngineEvent(end);
    await router.handleEngineEvent(end);
    expect(d.sessions.get(sid)).toMatchObject({ status: 'ready', durationMs: 8600 });
    expect(d.sent.filter((message) => message.type === 'session-ready')).toHaveLength(1);
  });

  it('createSession 收到的 pageContext 过 schema（真机 bug 回归：viewport 不得为 0）', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(
      makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }),
    );
    expect(d.createdContexts.length).toBe(1);
    const r = WalkthroughSessionSchema.safeParse({
      id: sid,
      mode: 'tab',
      outputTemplateId: 't',
      pageContext: d.createdContexts[0],
      startedAt: 1,
      status: 'recording',
    });
    expect(r.success).toBe(true);
  });

  it('非法信封被丢弃不炸（记 warn）', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await router.handle({ v: 1, channel: 'evil', type: 'x', payload: {}, requestId: 'r', ts: 0 });
      await router.handle(null);
      await router.handle('string');
      expect(d.saved.length).toBe(0);
      expect(warn.mock.calls.length).toBeGreaterThanOrEqual(3);
    } finally {
      warn.mockRestore();
    }
  });

  it('引擎事件 recording-started → 状态机 RECORDING 并保存快照', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }));
    await router.handleEngineEvent(
      makeEnvelope('wl/media', 'recording-started', { sessionId: sid }),
    );
    expect(d.saved.at(-1)).toMatchObject({ state: 'recording', sessionId: sid });
  });

  it('pause/resume：透传命令给引擎，并在引擎确认事件后迁移状态（真机 bug：暂停后 popup 无变化）', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-started', { sessionId: sid }));

    // pause 命令：透传给引擎
    await router.handle(makeEnvelope('wl/panel', 'pause', { sessionId: sid }));
    expect(d.sent.filter((m) => m.type === 'pause').length).toBe(1);
    // 引擎确认 → 快照 paused（popup 据此显示「已暂停」）
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-paused', { sessionId: sid }));
    expect(d.saved.at(-1)).toMatchObject({ state: 'paused', sessionId: sid });

    // resume 命令 + 引擎确认 → recording
    await router.handle(makeEnvelope('wl/panel', 'resume', { sessionId: sid }));
    expect(d.sent.filter((m) => m.type === 'resume').length).toBe(1);
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-resumed', { sessionId: sid }));
    expect(d.saved.at(-1)).toMatchObject({ state: 'recording', sessionId: sid });
  });

  it('set-mic-muted：校验 sessionId 与 muted 后透传给 Offscreen', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);

    await router.handle(makeEnvelope('wl/panel', 'set-mic-muted', { sessionId: sid, muted: true }));
    expect(d.sent.at(-1)).toEqual({
      channel: 'wl/media',
      type: 'set-mic-muted',
      payload: { sessionId: sid, muted: true },
    });

    const sentBefore = d.sent.length;
    await router.handle(makeEnvelope('wl/panel', 'set-mic-muted', { sessionId: sid, muted: 'yes' }));
    expect(d.sent).toHaveLength(sentBefore);
  });

  it('paused 态仍允许 finish / cancel', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-started', { sessionId: sid }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-paused', { sessionId: sid }));
    await router.handle(makeEnvelope('wl/panel', 'finish', { sessionId: sid, reason: 'finish' }));
    expect(d.saved.at(-1)).toMatchObject({ state: 'processing' });
  });

  it('recording-finished → PROCESSING→READY，session 收尾（durationMs 写回）', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-started', { sessionId: sid }));
    // finish 命令先迁移 recording→processing，引擎再回报 finished
    await router.handle(makeEnvelope('wl/panel', 'finish', { sessionId: sid, reason: 'finish' }));
    await router.handleEngineEvent(
      makeEnvelope('wl/media', 'recording-finished', { sessionId: sid, durationMs: 60_000, chunkCount: 12 }),
    );
    expect(d.saved.at(-1)).toMatchObject({ state: 'ready', sessionId: sid });
    expect(d.sessions.get(sid)?.status).toBe('ready');
    expect(d.sessions.get(sid)?.durationMs).toBe(60_000);
  });

  it('cancel：状态 CANCELLED + session cancelled + 发 stop(cancel) + 关 offscreen', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-started', { sessionId: sid }));
    await router.handle(makeEnvelope('wl/panel', 'cancel', { sessionId: sid, reason: 'cancel' }));
    expect(d.saved.at(-1)).toMatchObject({ state: 'cancelled' });
    expect(d.sessions.get(sid)?.status).toBe('cancelled');
    expect(d.sent.find((m) => m.type === 'stop-session' && (m.payload as { reason: string }).reason === 'cancel')).toBeDefined();
    expect(d.state.offscreenAlive).toBe(false);
  });

  it('冷启动恢复：活动态 + offscreen 死 → salvage → ready（durationMs 按分片估计）', async () => {
    const d = makeDeps();
    d.saved.push(makeSnapshot('recording', sid));
    d.sessions.set(sid, { id: sid, status: 'recording', durationMs: 0, title: 't' });
    const router = createRecorderRouter(d.deps);
    await router.recover();
    expect(d.saved.at(-1)).toMatchObject({ state: 'ready', sessionId: sid });
    expect(d.sessions.get(sid)?.status).toBe('ready');
    expect(d.sessions.get(sid)?.durationMs).toBe(42_000); // M-3：分片估计值透传
  });

  it('冷启动恢复：引擎活着且匹配 → 不误杀（C-1）', async () => {
    const d = makeDeps();
    d.saved.push(makeSnapshot('recording', sid));
    d.sessions.set(sid, { id: sid, status: 'recording', durationMs: 0, title: 't' });
    d.state.engineStatus = { sessionId: sid, state: 'recording' };
    const router = createRecorderRouter(d.deps);
    await router.recover();
    expect(d.saved.at(-1)).toMatchObject({ state: 'recording', sessionId: sid });
    expect(d.sessions.get(sid)?.status).toBe('recording'); // 未被 salvage
  });

  it('引擎事件 payload 伪造 → 丢弃不处理（C-3）', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }));
    await router.handleEngineEvent(makeEnvelope('wl/media', 'recording-started', { sessionId: sid }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // durationMs 负数：RecordingFinishedEventSchema 拒绝
      await router.handleEngineEvent(
        makeEnvelope('wl/media', 'recording-finished', { sessionId: sid, durationMs: -5, chunkCount: 1 }),
      );
      expect(d.saved.at(-1)).toMatchObject({ state: 'recording' }); // 状态未动
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('准备阶段任一步骤抛错（如 offscreen 创建失败）→ failed 带原因，不卡 preparing（真机 e2e 抓到）', async () => {
    const d = makeDeps();
    d.deps.ensureOffscreen = async () => {
      throw new Error('Could not create offscreen document: quota exceeded');
    };
    const router = createRecorderRouter(d.deps);
    await router.handle(
      makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }),
    );
    expect(d.saved.at(-1)).toMatchObject({ state: 'failed' });
    expect((d.saved.at(-1) as { detail?: string }).detail).toMatch(/offscreen/);
    // offscreen 若已创建，失败时不应残留
    expect(d.state.offscreenAlive).toBe(false);
  });

  it('get-status 返回当前快照', async () => {
    const d = makeDeps();
    const router = createRecorderRouter(d.deps);
    await router.handle(makeEnvelope('wl/panel', 'start-session', { mode: 'tab', outputTemplateId: 't', streamId: 's' }));
    const status = await router.handle(makeEnvelope('wl/panel', 'get-status', {}));
    expect(status).toMatchObject({ state: 'preparing', sessionId: sid });
  });
});
