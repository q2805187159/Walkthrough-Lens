import { fakeBrowser } from '@webext-core/fake-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackgroundWiring, type BrowserBinding } from '../src/background/wiring';
import { sessionArea } from '../src/state/sessionStore';
import { WalkthroughSessionSchema, type CapturedEvent, type WalkthroughSession } from '../src/types/schema';
import { makeEnvelope, parseEnvelope, type Envelope } from '../src/shared/protocol';
import { MessageRouter } from './helpers/messageRouter';

/**
 * 装配层端到端测试（Stage 2 评审核心诉求：装配层需要与纯逻辑层对等的验证手段）。
 *
 * 用真实 fake-browser（真 Chrome API 语义的 storage）驱动真实 createBackgroundWiring +
 * 真实 sessionArea；用 MessageRouter 模拟 Chrome 的多上下文消息路由（SW / offscreen /
 * panel 各自独立，sendMessage 排除发送方）。offscreen 的引擎行为由测试按真实时序模拟：
 * 响应命令、异步发回引擎事件。在 Node 中跑通
 * start-session → 快照落盘 → 引擎事件 → finish → session 收尾 → SW 冷启动恢复。
 */

function makeSessionsApi() {
  const map = new Map<string, WalkthroughSession>();
  const events: CapturedEvent[] = [];
  return {
    map,
    events,
    async create(s: WalkthroughSession) {
      map.set(s.id, WalkthroughSessionSchema.parse(s)); // 与 putSession 同样校验
    },
    async get(id: string) {
      return map.get(id);
    },
    async update(s: WalkthroughSession) {
      map.set(s.id, WalkthroughSessionSchema.parse(s));
    },
    async setStartedAt(id: string, startedAt: number) {
      const session = map.get(id);
      if (session?.status === 'recording') map.set(id, { ...session, startedAt });
    },
    async saveEvents(_id: string, batch: CapturedEvent[]) {
      events.push(...batch);
      return true;
    },
    async cancel(id: string) {
      const session = map.get(id);
      if (session) map.set(id, { ...session, status: 'cancelled' });
    },
  };
}

/** 三个真实上下文：sw / offscreen / panel。 */
function makeWorld(overrides: Partial<BrowserBinding> = {}) {
  const router = new MessageRouter();
  const sw = router.context('sw');
  const off = router.context('offscreen');
  const panel = router.context('panel');
  const permissions = router.context('permissions');

  const engine = {
    log: [] as string[],
    alive: false,
    /** offscreen 文档「加载」耗时（listener 注册 + engine-ready 之前的延迟） */
    loadDelayMs: 0,
    handler: null as ((env: Envelope) => unknown) | null,
    startAlive: null as (() => void) | null,
    emit(type: string, payload: unknown) {
      return off.sendMessage(makeEnvelope('wl/media', type, payload));
    },
  };
  // offscreen 上下文：listener 由 createDocument（文档加载完成）注册——与真实一致：
  // 文档刚创建时 listener 尚未存在。需要「引擎预存活」的用例调用 engine.startAlive()。
  // 与真实 offscreen main.ts 同纪律：不处理的消息返回 undefined（return false 会抢占
  // SW 主 listener 的响应——Chrome 多 listener 语义，真机 popup 闪烁 bug 的根因）。
  function offListener(raw: unknown): unknown {
    let env: Envelope;
    try {
      env = parseEnvelope(raw);
    } catch {
      return undefined;
    }
    if (env.channel !== 'wl/media') return undefined;
    engine.log.push(`engine<-${env.type}`);
    return engine.handler?.(env) ?? true;
  }
  engine.startAlive = () => {
    engine.alive = true;
    off.onMessage.addListener(offListener);
  };

  const opened: string[] = [];
  const tabMessages: Array<{ tabId: number; env: Envelope }> = [];
  const binding: BrowserBinding & { opened: string[] } = {
    extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    opened,
    sessionStorage: sessionArea(),
    runtime: {
      getContexts: async () => (engine.alive ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
      offscreen: {
        // 与真实 createDocument 一致：resolve 时文档刚创建、脚本还在加载——
        // listener 在「文档加载完成」后才注册并发 engine-ready（可注入延迟模拟慢加载）。
        createDocument: async () => {
          engine.alive = true;
          await new Promise((r) => setTimeout(r, engine.loadDelayMs));
          off.onMessage.addListener(offListener);
          void off.sendMessage(makeEnvelope('wl/media', 'engine-ready', {}));
        },
        closeDocument: async () => {
          engine.alive = false;
          off.onMessage.removeAll();
          // 重新挂回 listener 容器会被后续 createDocument 再加——这里清空即可
        },
      },
    },
    sendMessage: (env) => sw.sendMessage(env),
    sendToTab: async (tabId: number, env: Envelope) => {
      tabMessages.push({ tabId, env });
    },
    queryActiveTab: async () => ({ id: 7, url: 'https://example.com/app', title: '示例页' }),
    getTab: async (tabId: number) => ({ id: tabId, url: 'https://example.com/selected' }),
    getTabCaptureStreamId: async () => 'default-stream-id',
    openExtensionPage: async (path) => {
      opened.push(path);
    },
    requestViewportFromTab: async () => ({ width: 1440, height: 900 }),
    userAgent: 'test-agent',
    ...overrides,
  };

  function boot(
    analysis?: Parameters<typeof createBackgroundWiring>[3],
    workbench?: Parameters<typeof createBackgroundWiring>[5],
  ): ReturnType<typeof createBackgroundWiring> {
    const wiring = createBackgroundWiring(binding, sessions, undefined, analysis, undefined, workbench);
    sw.onMessage.removeAll();
    sw.onMessage.addListener((raw, sender) => wiring.onMessage(raw, sender));
    return wiring;
  }

  const sessions = makeSessionsApi();
  const sendFromPanel = (type: string, payload: unknown) =>
    panel.sendMessage(makeEnvelope('wl/panel', type, payload));

  return { router, sw, off, panel, permissions, engine, binding, opened, sessions, boot, sendFromPanel, tabMessages };
}

beforeEach(() => {
  fakeBrowser.reset();
  vi.stubGlobal('chrome', { storage: fakeBrowser.storage });
});

describe('workbench artifact resource ownership', () => {
  const sessionId = '0190a5e6-0000-7000-8000-000000000001';
  const request = { sessionId, profileId: 'fixture-model', templateId: 'builtin:walkthrough-review', instruction: '' };

  async function bootArtifacts() {
    const w = makeWorld();
    let extraFrame!: NonNullable<Parameters<NonNullable<NonNullable<Parameters<typeof createBackgroundWiring>[5]>['setExtraFrameRequester']>>[0]>;
    const result = { ok: true };
    const wiring = w.boot({
      listProfiles: async () => [],
      defaults: async () => ({ source: { kind: 'local' }, redact: true }),
      transcribe: async () => [],
    }, {
      organize: async () => result,
      chat: async () => result,
      undo: async () => result,
      requestExtraFrame: (...args) => extraFrame(...args),
      setExtraFrameRequester: (requester) => { extraFrame = requester; },
    });
    await wiring.recover();
    await w.sessions.create(WalkthroughSessionSchema.parse({
      id: sessionId, mode: 'screen', outputTemplateId: 'builtin:walkthrough-review',
      pageContext: { url: 'https://example.test', viewport: { width: 800, height: 600 } },
      startedAt: 10, durationMs: 5000, status: 'ready',
    }));
    return { ...w, wiring, extraFrame };
  }

  it('does not start analysis or close a document leased by independent frame extraction', async () => {
    const { wiring, engine, extraFrame } = await bootArtifacts();
    let finishFrame = () => undefined as void;
    engine.handler = ({ type }) => type === 'extract-frame-at' ? new Promise((resolve) => {
      finishFrame = () => resolve({ screenshotId: 'isolated-frame' });
    }) : { ok: true };
    const frame = extraFrame(sessionId, 10);
    await vi.waitFor(() => expect(engine.log).toContain('engine<-extract-frame-at'));
    const analysis = await wiring.pipeline(request, {});
    const frameHostStayedOpen = engine.alive;
    finishFrame();
    await expect(frame).resolves.toEqual({ screenshotId: 'isolated-frame' });
    expect(analysis).toMatchObject({ ok: false });
    expect(frameHostStayedOpen).toBe(true);
    expect(engine.log).not.toContain('engine<-process-artifacts');
  });

  it('signals the matching Offscreen job when analysis stops', async () => {
    const { wiring, engine } = await bootArtifacts();
    let processingPayload: unknown;
    let cancellationPayload: unknown;
    let finishProcessing = () => undefined as void;
    engine.handler = ({ type, payload }) => {
      if (type === 'process-artifacts') {
        processingPayload = payload;
        return new Promise((resolve) => { finishProcessing = () => resolve({ ok: false, error: '已停止' }); });
      }
      if (type === 'cancel-artifact-processing') {
        cancellationPayload = payload;
        finishProcessing();
      }
      return true;
    };
    const controller = new AbortController();
    const pending = wiring.pipeline(request, { signal: controller.signal });
    void pending.catch(() => undefined);
    await vi.waitFor(() => expect(engine.log).toContain('engine<-process-artifacts'));
    controller.abort();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    finishProcessing();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancellationPayload).toMatchObject({ sessionId, requestId: expect.any(String) });
    expect(processingPayload).toMatchObject(cancellationPayload as object);
    expect(engine.alive).toBe(false);
  });
});

it('does not consume another window’s stored Workbench handoff', async () => {
  const world = makeWorld();
  const wiring = world.boot();
  const sessionId = 'd17ca554-01b8-45da-9619-b6c2fa3cd61a';
  await world.sessions.create(WalkthroughSessionSchema.parse({
    id: sessionId, title: 'Finished', status: 'ready', mode: 'tab', startedAt: 1, durationMs: 5000,
    outputTemplateId: 'builtin:walkthrough-review', pageContext: {
      url: 'https://example.com/store', title: 'Store', viewport: { width: 800, height: 600 },
      userAgent: 'test', frameworkDetected: 'unknown',
    },
  }));
  await fakeBrowser.storage.session.set({
    'wl:workbench-handoff:22': { sessionId, windowId: 22, receivedAt: 2 },
  });
  const sender = { id: world.binding.extensionId, url: `chrome-extension://${world.binding.extensionId}/sidepanel.html` };
  const claim = makeEnvelope('wl/panel', 'claim-workbench-handoff', { windowId: 22 });
  await expect(Promise.resolve(wiring.onMessage(claim, { ...sender, tab: { windowId: 10 } as chrome.tabs.Tab })))
    .resolves.toBeUndefined();
  await expect(Promise.resolve(wiring.onMessage(claim, { ...sender, tab: { windowId: 22 } as chrome.tabs.Tab })))
    .resolves.toMatchObject({ sessionId, windowId: 22 });
});

describe('recording shortcuts', () => {
  const tab = { id: 7, url: 'https://example.com/app' };

  it('starts the current tab with the preferred template and toggles pause, resume and finish', async () => {
    const capture = vi.fn(async () => 'command-stream-id');
    const w = makeWorld({
      getTabCaptureStreamId: capture,
      getRecordingTemplateId: async () => 'builtin:sop-tutorial',
    });
    const wiring = w.boot();
    await wiring.recover();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    w.engine.handler = ({ type, payload }) => {
      if (type === 'start-tab-capture') {
        expect(payload).toMatchObject({ streamId: 'command-stream-id' });
        void w.engine.emit('recording-started', payload);
      }
      if (type === 'pause') void w.engine.emit('recording-paused', payload);
      if (type === 'resume') void w.engine.emit('recording-resumed', payload);
      if (type === 'stop-session') {
        void w.engine.emit('recording-finished', {
          sessionId: (payload as { sessionId: string }).sessionId, durationMs: 5012, chunkCount: 1,
        });
      }
      if (type === 'get-engine-status') {
        return { sessionId: [...w.sessions.map.keys()][0], state: 'recording', durationMs: 5000 };
      }
      return true;
    };
    await wiring.onCommand('toggle-recording', tab);
    await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording' }));
    expect(capture).toHaveBeenCalledWith(7);
    expect([...w.sessions.map.values()]).toEqual([expect.objectContaining({ outputTemplateId: 'builtin:sop-tutorial' })]);

    await wiring.onCommand('toggle-pause', tab);
    await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'paused' }));
    await wiring.onCommand('toggle-pause', tab);
    await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording' }));
    await wiring.onCommand('toggle-recording', tab);
    await vi.waitFor(() => expect([...w.sessions.map.values()]).toEqual([expect.objectContaining({ status: 'ready', durationMs: 5012 })]));
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('persists mark-moment against the active session even after switching the focused tab', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(30_000);
    try {
      const w = makeWorld({ getTabCaptureStreamId: async () => 'command-stream-id' });
      const wiring = w.boot();
      await wiring.recover();
      await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
      w.engine.handler = ({ type, payload }) => {
        if (type === 'start-tab-capture') {
          void w.engine.emit('recording-started', { sessionId: (payload as { sessionId: string }).sessionId, startedAt: 25_000 });
        }
        if (type === 'get-engine-status') {
          return { sessionId: [...w.sessions.map.keys()][0], state: 'recording', durationMs: 5000 };
        }
        return true;
      };
      await wiring.onCommand('toggle-recording', tab);
      await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording' }));
      const [sessionId] = w.sessions.map.keys();
      await wiring.onCommand('mark-moment', { id: 12, url: 'https://example.com/other' });
      expect(w.sessions.events).toEqual([expect.objectContaining({ sessionId, timestampMs: 5000, kind: 'manual_mark' })]);
    } finally {
      now.mockRestore();
    }
  });

  it('opens visible microphone consent before asking Chrome for a short-lived tab stream ID', async () => {
    const capture = vi.fn(async () => 'expired-stream-id');
    const w = makeWorld({ getTabCaptureStreamId: capture });
    const wiring = w.boot();
    await wiring.recover();

    await wiring.onCommand('toggle-recording', tab);

    expect(w.opened).toEqual(['/permissions.html']);
    expect(capture).not.toHaveBeenCalled();
    expect(w.sessions.map.size).toBe(0);
  });

  it('ignores non-start commands and protected pages, then retries after a failed session', async () => {
    const capture = vi.fn(async () => 'command-stream-id');
    const w = makeWorld({ getTabCaptureStreamId: capture });
    const wiring = w.boot();
    await wiring.recover();
    await wiring.onCommand('mark-moment', tab);
    await wiring.onCommand('toggle-pause', tab);
    await wiring.onCommand('unknown', tab);
    await wiring.onCommand('toggle-recording', { id: 7, url: 'chrome://extensions/' });
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true, 'wl:recorderSnapshot': { state: 'failed', updatedAt: 123 } });
    await wiring.recover();
    w.engine.handler = ({ type, payload }) => {
      if (type === 'start-tab-capture') void w.engine.emit('recording-started', payload);
      return true;
    };
    await wiring.onCommand('toggle-recording', tab);
    await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording' }));
    expect(capture).toHaveBeenCalledTimes(1);
    expect(w.sessions.map.size).toBe(1);
    expect(w.sessions.events).toEqual([]);
  });
});

describe('visible desktop capture fallback', () => {
  it('binds recorder commands to the trusted picker tab and reports its media time', async () => {
    const pickerTabId = 41;
    const openCapturePickerPage = vi.fn(async () => pickerTabId);
    const w = makeWorld({ openCapturePickerPage });
    const sendMessage = w.binding.sendMessage;
    const pickerCommands = vi.fn(async (env: Envelope) => env.type === 'get-engine-status'
      ? { ...env.payload as object, state: 'recording', durationMs: 5700 }
      : true);
    w.binding.sendMessage = (env) => env.channel === 'wl/capture-picker' ? pickerCommands(env) : sendMessage(env);
    const wiring = w.boot();
    await wiring.recover();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    await w.sendFromPanel('start-session', { mode: 'screen', outputTemplateId: 't', micDeviceId: 'mic-2' });
    const sessionId = [...w.sessions.map.keys()][0];
    if (!sessionId) throw new Error('No prepared desktop session');
    await w.engine.emit('engine-error', { sessionId, code: 'display-context-unavailable', message: 'not focused' });
    expect(openCapturePickerPage).toHaveBeenCalledExactlyOnceWith(`capture-picker.html?sessionId=${sessionId}`);
    expect(await w.binding.sessionStorage.get('wl:capturePicker')).toMatchObject({ tabId: pickerTabId, sessionId, micDeviceId: 'mic-2' });
    expect(w.engine.alive).toBe(false);

    const ready = makeEnvelope('wl/media', 'recording-started', { sessionId });
    const sender = {
      id: w.binding.extensionId,
      url: `chrome-extension://${w.binding.extensionId}/capture-picker.html?sessionId=${sessionId}`,
      frameId: 0,
    };
    await wiring.onMessage(ready, { ...sender, tab: { id: 51 } as chrome.tabs.Tab });
    expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'preparing' });
    await wiring.onMessage(ready, { ...sender, tab: { id: pickerTabId } as chrome.tabs.Tab });
    expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording', mode: 'screen', durationMs: 5700 });
    await w.sendFromPanel('pause', { sessionId });
    expect(pickerCommands).toHaveBeenCalledWith(expect.objectContaining({ type: 'pause', payload: { sessionId } }));
    await wiring.onTabRemoved(pickerTabId);
    expect(await w.binding.sessionStorage.get('wl:capturePicker')).toBeUndefined();
    expect(w.sessions.map.get(sessionId)?.status).toBe('ready');
  });
});

describe('Stage 3 tab-scoped recording artifacts', () => {
  it('recovers capsule state and forwards audio only to the tab captured at start', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    let sessionId = '';
    w.engine.handler = (env) => {
      if (env.type === 'start-tab-capture') {
        ({ sessionId } = env.payload as { sessionId: string });
        void w.engine.emit('recording-started', { sessionId, startedAt: 12_345 });
      }
      if (env.type === 'get-engine-status') return { sessionId, state: 'recording', durationMs: 200 };
      return undefined;
    };
    const owner = w.router.context('owner', contentSender(11));
    const sibling = w.router.context('sibling', contentSender(7));
    const status = makeEnvelope('wl/capsule', 'get-status', {});
    await w.sendFromPanel('start-session', { mode: 'tab', targetTabId: 11, outputTemplateId: 't', streamId: 's' });
    await vi.waitFor(() => expect(w.tabMessages).toEqual(expect.arrayContaining([
      { tabId: 11, env: expect.objectContaining({ type: 'set-state', payload: expect.objectContaining({ state: 'recording', startedAt: 12_345 }) }) },
    ])));
    await w.engine.emit('audio-level', { sessionId, level: 0.6 });
    await w.engine.emit('mic-muted', { sessionId, muted: true });
    expect(w.tabMessages.filter(({ env }) => env.type === 'audio-level').map(({ tabId }) => tabId)).toEqual([11]);
    expect(w.tabMessages.filter(({ env }) => env.type === 'mic-muted').map(({ tabId }) => tabId)).toEqual([11]);

    const freshWorker = w.boot();
    await freshWorker.router.recover();
    expect(await owner.sendMessage(status)).toMatchObject({ sessionId, state: 'recording', startedAt: 12_345, micMuted: true });
    expect(await sibling.sendMessage(status)).toBeUndefined();
  });

  it('accepts only validated events and screenshot requests from the recording tab', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    let sessionId = '';
    const screenshotId = '0190a5e6-0000-7000-8000-000000000011';
    w.engine.handler = (env) => {
      if (env.type === 'start-tab-capture') {
        ({ sessionId } = env.payload as { sessionId: string });
        void w.engine.emit('recording-started', { sessionId });
      }
      if (env.type === 'capture-annotation') return { screenshotId, width: 1280, height: 720 };
      return undefined;
    };
    const owner = w.router.context('owner', contentSender(7));
    const sibling = w.router.context('sibling', contentSender(8));
    await w.sendFromPanel('start-session', { mode: 'tab', streamId: 's', outputTemplateId: 't' });
    await vi.waitFor(async () => expect(await owner.sendMessage(makeEnvelope('wl/capsule', 'get-status', {}))).toMatchObject({ state: 'recording' }));
    const event = { id: '0190a5e6-0000-7000-8000-000000000010', sessionId, timestampMs: 20, kind: 'click' };
    const batch = makeEnvelope('session/*', 'events-batch', { sessionId, events: [event] });
    const screenshot = makeEnvelope('wl/capsule', 'capture-annotation', { sessionId, timestampMs: 20 });
    expect(await sibling.sendMessage(batch)).toBeUndefined();
    expect(await sibling.sendMessage(screenshot)).toBeUndefined();
    expect(await owner.sendMessage(makeEnvelope('session/*', 'events-batch', { sessionId, events: [{ ...event, timestampMs: -1 }] }))).toBeUndefined();
    expect(await owner.sendMessage(batch)).toBe(true);
    expect(w.sessions.events).toEqual([event]);
    expect(await owner.sendMessage(screenshot)).toEqual({ screenshotId, width: 1280, height: 720 });
    expect(w.engine.log.filter((entry) => entry === 'engine<-capture-annotation')).toHaveLength(1);

    await sibling.sendMessage(makeEnvelope('wl/panel', 'cancel', { sessionId, reason: 'cancel' }));
    expect(w.engine.log).not.toContain('engine<-stop-session');
    await owner.sendMessage(makeEnvelope('wl/panel', 'cancel', { sessionId, reason: 'cancel' }));
    expect(w.tabMessages.at(-1)).toMatchObject({ tabId: 7, env: { type: 'set-state', payload: { state: 'finished' } } });
    expect(await owner.sendMessage(batch)).toBeUndefined();
  });

  it('keeps screen recording independent of the active web tab', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    const started = w.router.context('content', contentSender(7));
    w.engine.handler = (env) => {
      if (env.type === 'start-display-capture') void w.engine.emit('recording-started', env.payload);
      return undefined;
    };
    await w.sendFromPanel('start-session', { mode: 'screen', outputTemplateId: 't' });
    await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording' }));
    expect(await started.sendMessage(makeEnvelope('wl/capsule', 'get-status', {}))).toBeUndefined();
    expect(w.tabMessages).toEqual([]);
  });

  it('does not reopen the capsule when an older engine query finishes after cancellation', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    let sessionId = '';
    let pendingStart: Promise<unknown> | undefined;
    let releaseStatus: (() => void) | undefined;
    w.engine.handler = (env) => {
      if (env.type === 'start-tab-capture') {
        ({ sessionId } = env.payload as { sessionId: string });
        pendingStart = w.engine.emit('recording-started', { sessionId });
      }
      if (env.type === 'get-engine-status') {
        return new Promise((resolve) => { releaseStatus = () => resolve({ sessionId, state: 'recording', durationMs: 0 }); });
      }
      return undefined;
    };

    await w.sendFromPanel('start-session', { mode: 'tab', streamId: 's', outputTemplateId: 't' });
    await vi.waitFor(() => expect(releaseStatus).toBeDefined());
    await w.sendFromPanel('cancel', { sessionId, reason: 'cancel' });
    releaseStatus?.();
    await pendingStart;

    const states = w.tabMessages.map(({ env }) => (env.payload as { state: string }).state);
    expect(states).toEqual(['finished']);
  });

  it('leaves the session cancelled when recording-start persistence completes after cancel', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    let sessionId = '';
    let pendingStart: Promise<unknown> | undefined;
    let releaseWrite: (() => void) | undefined;
    const writeStart = w.sessions.setStartedAt;
    w.sessions.setStartedAt = async (id, startedAt) => {
      await new Promise<void>((resolve) => { releaseWrite = resolve; });
      await writeStart(id, startedAt);
    };
    w.engine.handler = (env) => {
      if (env.type === 'start-tab-capture') {
        ({ sessionId } = env.payload as { sessionId: string });
        pendingStart = w.engine.emit('recording-started', { sessionId, startedAt: 12_345 });
      }
      return undefined;
    };

    await w.sendFromPanel('start-session', { mode: 'tab', streamId: 's', outputTemplateId: 't' });
    await vi.waitFor(() => expect(releaseWrite).toBeDefined());
    await w.sendFromPanel('cancel', { sessionId, reason: 'cancel' });
    releaseWrite?.();
    await expect(pendingStart).resolves.toBeUndefined();
    expect(w.sessions.map.get(sessionId)).toMatchObject({ status: 'cancelled' });
  });
});

function contentSender(id: number): chrome.runtime.MessageSender {
  return { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', url: 'https://example.com/app', frameId: 0, tab: { id, url: 'https://example.com/app' } as chrome.tabs.Tab };
}

describe('装配层端到端：完整 start → recording → finish 链路', () => {
  it('start-session(tab)：会话按 schema 入库、快照落 storage.session、引擎收到带 streamId 的命令', async () => {
    const w = makeWorld();
    // 首次使用：引导页打开后立刻回执授权（panel → SW，经路由器）。
    // 真机竞态回归：回执可能在 openPage 返回前到达（引导页已授权自动上报），
    // micBootstrap 必须先挂回调再开页，否则快速回执丢失导致永久挂起。
    w.binding.openExtensionPage = async (path) => {
      w.opened.push(path);
      await w.permissions.sendMessage(makeEnvelope('wl/panel', 'mic-permission-result', { granted: true }));
    };
    w.boot();

    w.engine.handler = (env) => {
      if (env.type === 'start-tab-capture') {
        const p = env.payload as { sessionId: string; streamId: string };
        expect(p.streamId).toBe('from-popup'); // SW 把 popup 传入的 streamId 原样透传给引擎
        void w.engine.emit('recording-started', { sessionId: p.sessionId });
      }
      return undefined;
    };

    await w.sendFromPanel('start-session', {
      mode: 'tab',
      outputTemplateId: 'builtin:walkthrough-review',
      streamId: 'from-popup',
    });
    // recording-started 异步回到 SW → 快照转 recording
    await vi.waitFor(async () => {
      const raw = await fakeBrowser.storage.session.get('wl:recorderSnapshot');
      const snap = raw['wl:recorderSnapshot'] as { state?: string; detail?: string };
      if (snap?.state === 'failed') throw new Error(`preparation failed: ${snap.detail}`);
      expect(snap).toMatchObject({ state: 'recording' });
    });

    // 1) 会话入库且过 schema（真机 bug：viewport {0,0} 的回归守护）
    expect(w.sessions.map.size).toBe(1);
    const session = [...w.sessions.map.values()][0]!;
    expect(session.pageContext.viewport).toEqual({ width: 1440, height: 900 });
    expect(session.pageContext.url).toBe('https://example.com/app');

    // 2) 快照落 storage.session（真机 bug：set 两参签名的回归守护）
    const raw = await fakeBrowser.storage.session.get('wl:recorderSnapshot');
    expect(raw['wl:recorderSnapshot']).toMatchObject({ state: 'recording', sessionId: session.id });

    // 3) 引擎确实收到了启动命令；引导页开过
    expect(w.engine.log).toContain('engine<-start-tab-capture');
    expect(w.opened).toEqual(['/permissions.html']);

    // 4) micGranted 已持久化
    expect((await fakeBrowser.storage.session.get('wl:micGranted'))['wl:micGranted']).toBe(true);

    // 5) get-status 回报真实状态
    const status = (await w.sendFromPanel('get-status', {})) as { state: string };
    expect(status.state).toBe('recording');
  });

  it('finish：SW 发 stop-session，引擎回报 finished → 会话 ready + durationMs 写回', async () => {
    const w = makeWorld();
    const wiring = w.boot();
    // 预置 mic 已授权，跳过引导（第二次录制不再弹引导页）。
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });

    let sessionId = '';
    w.engine.handler = (env) => {
      const p = env.payload as { sessionId: string };
      if (env.type === 'start-tab-capture') {
        sessionId = p.sessionId;
        void w.engine.emit('recording-started', { sessionId });
      }
      if (env.type === 'stop-session') {
        void w.engine.emit('recording-finished', { sessionId, durationMs: 60_000, chunkCount: 12 });
        w.engine.alive = false; // 用毕关闭 offscreen
      }
      return undefined;
    };

    await w.sendFromPanel('start-session', { mode: 'tab', outputTemplateId: 't', streamId: 'from-popup' });
    await vi.waitFor(async () => {
      const s = (await w.sendFromPanel('get-status', {})) as { state: string };
      expect(s.state).toBe('recording');
    });
    expect(w.opened).toEqual([]); // 已授权：没再开引导页

    await w.sendFromPanel('finish', { sessionId, reason: 'finish' });
    await vi.waitFor(() => {
      expect(w.sessions.map.get(sessionId)!.status).toBe('ready');
    });
    expect(w.sessions.map.get(sessionId)!.durationMs).toBe(60_000);
    const snap = (await fakeBrowser.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'];
    expect(snap).toMatchObject({ state: 'ready' });
    void wiring;
  });

  it('引擎启动失败（mic 被拒）→ 状态 failed 且 detail 可读；之后可重新开始', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });

    let n = 0;
    w.engine.handler = (env) => {
      const p = env.payload as { sessionId: string };
      n += 1;
      if (n === 1) {
        void w.engine.emit('engine-error', {
          sessionId: p.sessionId,
          code: 'mic-denied',
          message: 'NotAllowedError',
        });
      } else {
        void w.engine.emit('recording-started', { sessionId: p.sessionId });
      }
      return undefined;
    };

    await w.sendFromPanel('start-session', { mode: 'screen', outputTemplateId: 't' });
    await vi.waitFor(async () => {
      const failed = (await w.sendFromPanel('get-status', {})) as { state: string; detail?: string };
      expect(failed.state).toBe('failed');
      expect(failed.detail).toMatch(/NotAllowedError/);
    });

    // 真机 bug 回归：failed 之后必须能重新开始（而不是卡死在非法迁移）
    await w.sendFromPanel('start-session', { mode: 'tab', outputTemplateId: 't', streamId: 'from-popup' });
    await vi.waitFor(async () => {
      const again = (await w.sendFromPanel('get-status', {})) as { state: string };
      expect(again.state).toBe('recording');
    });
  });

  it('辅助 listener 不得抢占主 listener 的响应：get-status 每次都必须拿到有效状态（真机 bug：popup 录制中闪烁）', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    w.engine.handler = (env) => {
      if (env.type === 'start-display-capture') {
        const p = env.payload as { sessionId: string };
        void w.engine.emit('recording-started', { sessionId: p.sessionId });
      }
      return undefined;
    };
    await w.sendFromPanel('start-session', { mode: 'screen', outputTemplateId: 't' });
    await vi.waitFor(async () => {
      const s = (await w.sendFromPanel('get-status', {})) as { state?: string };
      expect(s?.state).toBe('recording');
    });
    // 连续 10 次 get-status：全部必须是有效对象（根因是 mic/engine-ready 握手 listener
    // 对所有消息 return false，按 Chrome 语义抢占 async 主 listener 的响应）。
    for (let i = 0; i < 10; i++) {
      const s = (await w.sendFromPanel('get-status', {})) as { state?: string } | undefined;
      expect(s, `第 ${i + 1} 次 get-status`).toMatchObject({ state: 'recording' });
    }
  });

  it('offscreen 文档刚创建、listener 未就绪时发命令不丢（真机 e2e：Receiving end does not exist）', async () => {
    const w = makeWorld();
    // 文档加载 30ms 后才注册 listener 并发 engine-ready——SW 必须等握手再发命令。
    w.engine.loadDelayMs = 30;
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    w.engine.handler = (env) => {
      if (env.type === 'start-display-capture') {
        const p = env.payload as { sessionId: string };
        void w.engine.emit('recording-started', { sessionId: p.sessionId });
      }
      return undefined;
    };

    await w.sendFromPanel('start-session', { mode: 'screen', outputTemplateId: 't' });
    await vi.waitFor(async () => {
      const s = (await w.sendFromPanel('get-status', {})) as { state: string };
      expect(s.state).toBe('recording');
    });
    expect(w.engine.log).toContain('engine<-start-display-capture');
  });

  it('伪造 payload 的引擎事件被丢弃（C-3）：状态不变', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    let sessionId = '';
    w.engine.handler = (env) => {
      if (env.type === 'start-tab-capture') {
        ({ sessionId } = env.payload as { sessionId: string });
        void w.engine.emit('recording-started', { sessionId });
      }
      return undefined;
    };
    await w.sendFromPanel('start-session', { mode: 'tab', outputTemplateId: 't', streamId: 'from-popup' });
    await vi.waitFor(async () => {
      const s = (await w.sendFromPanel('get-status', {})) as { state: string };
      expect(s.state).toBe('recording');
    });

    // 伪造：durationMs 负数（过信封但 payload 非法）
    await w.off.sendMessage(
      makeEnvelope('wl/media', 'recording-finished', {
        sessionId,
        durationMs: -999,
        chunkCount: 0,
      }),
    );
    const status = (await w.sendFromPanel('get-status', {})) as { state: string };
    expect(status.state).toBe('recording'); // 未被伪造事件推进
    expect(w.sessions.map.get(sessionId)!.status).toBe('recording');
  });
});

describe('装配层端到端：SW 冷启动恢复', () => {
  it('引擎还活着且会话匹配 → 不误杀（C-1）；引擎死了 → salvage 为 ready', async () => {
    const w = makeWorld();
    w.boot();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    let sessionId = '';
    w.engine.handler = (env) => {
      if (env.type === 'get-engine-status') {
        // offscreen 的真实实现直接返回 engine.status()，不依赖 payload。
        return { sessionId, state: 'recording' };
      }
      const p = env.payload as { sessionId: string };
      sessionId = p.sessionId;
      if (env.type === 'start-tab-capture') void w.engine.emit('recording-started', { sessionId });
      return undefined;
    };
    await w.sendFromPanel('start-session', { mode: 'tab', outputTemplateId: 't', streamId: 'from-popup' });
    await vi.waitFor(async () => {
      const s = (await w.sendFromPanel('get-status', {})) as { state: string };
      expect(s.state).toBe('recording');
    });
    expect(w.engine.alive).toBe(true);

    // SW 冷启动：新建 wiring（内存态全丢，只剩 storage.session），执行 recover。
    w.router.context('sw'); // 旧 SW 的 listener 仍在也无妨——新 wiring 挂新的
    const w2 = w.boot();
    await w2.router.recover();
    const kept = (await fakeBrowser.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'];
    expect(kept).toMatchObject({ state: 'recording', sessionId }); // 未被 salvage
    expect(w.sessions.map.get(sessionId)!.status).toBe('recording');

    // 引擎死亡：再次冷启动 → salvage。
    w.engine.alive = false;
    const w3 = w.boot();
    await w3.router.recover();
    const salvaged = (await fakeBrowser.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'];
    expect(salvaged).toMatchObject({ state: 'ready', sessionId });
    expect(w.sessions.map.get(sessionId)!.status).toBe('ready');
  });

  it('SW 冷启动遇到 0 分片 preparing 快照且引擎已死 → 自动 cancelled（不误建 0 秒空 ready 会话）', async () => {
    const w = makeWorld();
    const sessionId = '0190a5e6-0000-7000-8000-000000000099';
    await w.sessions.create(WalkthroughSessionSchema.parse({
      id: sessionId, mode: 'tab', outputTemplateId: 'builtin:auto-smart',
      pageContext: { url: 'https://example.test', viewport: { width: 1280, height: 720 } },
      startedAt: 10, durationMs: 0, status: 'recording',
    }));
    await fakeBrowser.storage.session.set({
      'wl:recorderSnapshot': { state: 'preparing', sessionId, updatedAt: 100 },
    });
    const wiring = w.boot();
    await wiring.recover();
    const snap = (await fakeBrowser.storage.session.get('wl:recorderSnapshot'))['wl:recorderSnapshot'];
    expect(snap).toMatchObject({ state: 'cancelled', sessionId });
    expect(w.sessions.map.get(sessionId)?.status).toBe('cancelled');
  });
});

describe('Phase 5 wiring additions (popup model readiness, mark toast, native stop handoff, picker annotation)', () => {
  it('allows popup.html to query list-model-profiles without exposing keys', async () => {
    const w = makeWorld();
    const listProfiles = vi.fn(async () => [{ id: 'custom-1', name: 'OpenAI', builtIn: false, hasKey: true }]);
    const wiring = createBackgroundWiring(w.binding, w.sessions, undefined, undefined, {
      listProfiles,
      saveProfile: async () => ({}),
      deleteProfile: async () => ({}),
      listModels: async () => ({ models: [] }),
      probe: async () => ({ ok: true }),
      requestCompletion: async () => ({}),
      assignRole: async () => ({}),
      updateCapabilities: async () => ({}),
      getRoleAssignments: async () => ({}),
    });
    const popupSender = {
      id: w.binding.extensionId,
      url: `chrome-extension://${w.binding.extensionId}/popup.html`,
    };
    const res = await wiring.onMessage(makeEnvelope('wl/panel', 'list-model-profiles', {}), popupSender);
    expect(listProfiles).toHaveBeenCalledTimes(1);
    expect(res).toEqual([{ id: 'custom-1', name: 'OpenAI', builtIn: false, hasKey: true }]);
  });

  it('sends wl/capsule mark-toast on Alt+Shift+M mark-moment command', async () => {
    const w = makeWorld({ getTabCaptureStreamId: async () => 'stream-mark' });
    const wiring = w.boot();
    await wiring.recover();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    w.engine.handler = ({ type, payload }) => {
      if (type === 'start-tab-capture') {
        void w.engine.emit('recording-started', { sessionId: (payload as { sessionId: string }).sessionId, startedAt: 1000 });
      }
      if (type === 'get-engine-status') {
        return { sessionId: [...w.sessions.map.keys()][0], state: 'recording', durationMs: 5000 };
      }
      return true;
    };
    await wiring.onCommand('toggle-recording', { id: 7, url: 'https://example.com/app' });
    await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording' }));
    await wiring.onCommand('mark-moment', { id: 7, url: 'https://example.com/app' });
    expect(w.tabMessages).toEqual(expect.arrayContaining([
      {
        tabId: 7,
        env: expect.objectContaining({
          channel: 'wl/capsule',
          type: 'mark-toast',
          payload: expect.objectContaining({ text: '已打点 · 00:05' }),
        }),
      },
    ]));
  });

  it('triggers offerHandoff when native browser Stop Sharing ends recording directly', async () => {
    const openWorkbench = vi.fn(async () => undefined);
    const pickerTabId = 41;
    const w = makeWorld({
      openCapturePickerPage: async () => pickerTabId,
      preferVisibleDisplayCapture: true,
      openWorkbench,
      autoOpenWorkbench: async () => true,
    });
    const sendMessage = w.binding.sendMessage;
    w.binding.sendMessage = (env) => env.channel === 'wl/capture-picker'
      ? Promise.resolve(env.type === 'get-engine-status' ? { ...env.payload as object, state: 'recording', durationMs: 3200 } : true)
      : sendMessage(env);
    const wiring = w.boot();
    await wiring.recover();
    await fakeBrowser.storage.session.set({ 'wl:micGranted': true });
    await w.sendFromPanel('start-session', { mode: 'screen', outputTemplateId: 't' });
    const sessionId = [...w.sessions.map.keys()][0]!;
    const pickerSender = {
      id: w.binding.extensionId,
      url: `chrome-extension://${w.binding.extensionId}/capture-picker.html?sessionId=${sessionId}`,
      frameId: 0,
      tab: { id: pickerTabId, windowId: 88 } as chrome.tabs.Tab,
    };
    await wiring.onMessage(makeEnvelope('wl/media', 'recording-started', { sessionId }), pickerSender);
    await wiring.onMessage(
      makeEnvelope('wl/media', 'recording-finished', { sessionId, durationMs: 3200, chunkCount: 1 }),
      pickerSender,
    );
    expect(openWorkbench).toHaveBeenCalledWith(88);
    expect(await fakeBrowser.storage.session.get('wl:workbench-handoff:88')).toMatchObject({
      'wl:workbench-handoff:88': expect.objectContaining({ sessionId, windowId: 88 }),
    });
  });

  it('persists wl:micGranted in localStorage across browser restarts and clears it on mic-denied engine error', async () => {
    const localMap = new Map<string, unknown>();
    const localStorage = {
      get: async (key: string) => localMap.get(key),
      set: async (key: string, value: unknown) => { localMap.set(key, value); },
      remove: async (key: string) => { localMap.delete(key); },
    };
    const w = makeWorld({ localStorage });
    const wiring = w.boot();
    await wiring.recover();

    // Grant mic via permissions page
    wiring.onMessage(
      makeEnvelope('wl/panel', 'mic-permission-result', { granted: true }),
      { id: w.binding.extensionId, url: `chrome-extension://${w.binding.extensionId}/permissions.html` },
    );
    await vi.waitFor(() => expect(localMap.get('wl:micGranted')).toBe(true));

    // Simulate browser restart: sessionStorage cleared, localStorage retained
    await fakeBrowser.storage.session.clear();
    w.engine.handler = ({ type, payload }) => {
      if (type === 'start-tab-capture') void w.engine.emit('recording-started', payload);
      return true;
    };
    await wiring.onCommand('toggle-recording', { id: 7, url: 'https://example.com/app' });
    await vi.waitFor(async () => expect(await w.sendFromPanel('get-status', {})).toMatchObject({ state: 'recording' }));
    expect(w.opened).toEqual([]);

    // Now simulate engine reporting mic-denied error -> should clear wl:micGranted in both session and local
    const sessionId = [...w.sessions.map.keys()][0]!;
    await w.engine.emit('engine-error', { sessionId, code: 'mic-denied', message: 'NotAllowedError' });
    await vi.waitFor(() => expect(localMap.get('wl:micGranted')).toBe(false));
  });
});
