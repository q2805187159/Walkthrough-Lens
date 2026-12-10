/**
 * Background Service Worker 装配工厂（Stage 2 真机 bug 系列的根治）。
 *
 * 设计纪律：装配层必须是**可在 Node 中用 fake-browser 完整驱动**的纯函数工厂——
 * 不 import wxt 全局、不直接摸 globalThis.chrome。entrypoints/background.ts 只做
 * 一行调用。tests/wiring.test.ts 用真实 fake-browser 跑完整 start→事件→finish 链路，
 * 这是装配层与纯逻辑层之间的「对等验证手段」（Stage 2 评审核心诉求）。
 *
 * MV3 纪律：零跨生命周期业务态（快照 / micGranted 均落 storage.session）。
 */
import { createRecorderRouter, type RecorderRouter, type RouterDeps } from './router';
import { z } from 'zod';
import { StorageMaintenanceRequestSchema, type createSettingsMaintenance } from './settingsMaintenance';
import { type createSettingsAsrTest } from './settingsAsr';
import { type getLocalWhisperCacheStatus } from '../asr/whisperCache';
import { resolveOutputTemplate, type listOutputTemplates } from '../ai/outputTemplates';
import { createWorkbenchPipeline } from './workbenchPipeline';
import { WorkbenchPipelineRequestSchema, type WorkbenchStreamOptions } from '../shared/workbenchStreamProtocol';
import { AnalysisStageEventSchema } from '../shared/analysisProtocol';
import { createWorkbenchHandoffStore, WorkbenchHandoffRequestSchema } from '../shared/workbenchHandoff';
import { createMicBootstrap, type MicResult } from './micPermission';
import { createOffscreenManager, type ChromeRuntimeLike } from './offscreenManager';
import { buildPageContext, canUsePageCapture } from './pageContext';
import { createSessionStore, type SessionStore, type StorageAreaLike } from '../state/sessionStore';
import { makeSnapshot, transition, type RecorderSnapshot } from '../state/recorderState';
import {
  AnnotationCaptureRequestSchema,
  AnnotationCaptureResultSchema,
  ENGINE_EVENT_SCHEMAS,
  EngineControlSchema,
  EventsBatchSchema,
  ManualMarkCommandSchema,
  MicPermissionResultSchema,
  SetMicMutedSchema,
  StartDisplayCaptureSchema,
  makeEnvelope,
  parseEnvelope,
  type CapsuleStateEvent,
  type Envelope,
  type StartDisplayCapture,
} from '../shared/protocol';
import { formatElapsedMs } from '../probe/capsule-ui';
import {
  CAPTURE_PICKER_CHANNEL,
  CAPTURE_PICKER_KEY,
  CAPTURE_PICKER_PAGE,
  CAPTURE_PICKER_UNAVAILABLE,
  CapturePickerSessionSchema,
} from '../shared/capturePickerProtocol';
import type { CapturedEvent, ModelProfile, TranscriptSegment, WalkthroughSession } from '../types/schema';
import { AnalysisRequestSchema, AnalysisResultSchema, PreparedAudioSchema, type AnalysisRequest, type AnalysisResult, type PreparedAudio } from '../shared/analysisProtocol';
import { ModelCompletionRequestSchema, ModelListRequestSchema, ModelProfileIdSchema, ModelRoleAssignmentSchema, ModelProbeRequestSchema, ListModelsDraftRequestSchema, ProbeModelDraftRequestSchema } from '../shared/analysisProtocol';
import {
  WorkbenchChatRequestSchema,
  WorkbenchCompactRequestSchema,
  WorkbenchDiscardRunRequestSchema,
  WorkbenchOrganizeRequestSchema,
  WorkbenchRewindRequestSchema,
  WorkbenchUndoRequestSchema,
  SaveModelProfileRequestSchema,
  ExtraFrameRequestSchema,
} from '../shared/analysisProtocol';

const MIC_KEY = 'wl:micGranted';
const MIC_MUTED_KEY = 'wl:micMuted';
const MIC_FALLBACK_KEY = 'wl:micDeviceFallback';

export function resolveFinishSessionTitle(
  session: Pick<WalkthroughSession, 'title'> & { pageContext: { title?: string } },
): string {
  const current = session.title?.trim() ?? '';
  const pageTitle = session.pageContext.title?.trim() ?? '';
  if ((!current || current === '未命名会话') && pageTitle) {
    return pageTitle.slice(0, 36);
  }
  return session.title;
}

type RecordingTab = Pick<chrome.tabs.Tab, 'id' | 'url' | 'title'> & { windowId?: number };

/** 装配所需的浏览器能力（由 entrypoint 用 wxt/browser + chrome 提供，测试用 fake-browser）。 */
export interface BrowserBinding {
  extensionId: string;
  /** 消息总线（runtime.sendMessage） */
  sendMessage(envelope: Envelope): Promise<unknown>;
  /** storage.session（已验证签名的 StorageAreaLike，见 sessionStore.sessionArea） */
  sessionStorage: StorageAreaLike;
  /** 可选 storage.local，用于跨重启持久化 wl:micGranted */
  localStorage?: StorageAreaLike;
  /** offscreen 管理（chrome.runtime.getContexts + chrome.offscreen） */
  runtime: ChromeRuntimeLike;
  /** 标签页与采集 */
  queryActiveTab(): Promise<RecordingTab>;
  getTab(tabId: number): Promise<RecordingTab>;
  getTabCaptureStreamId(tabId: number): Promise<string>;
  getRecordingTemplateId?(): Promise<string>;
  getOutputTemplates?: typeof listOutputTemplates;
  settings?: {
    maintain: ReturnType<typeof createSettingsMaintenance>;
    testAsr: ReturnType<typeof createSettingsAsrTest>;
    cacheStatus: typeof getLocalWhisperCacheStatus;
    clearCache(): Promise<boolean>;
  };
  autoOpenWorkbench?(): Promise<boolean>;
  openWorkbench?(windowId: number): Promise<void>;
  getSenderWindowId?(sender: chrome.runtime.MessageSender): Promise<number | undefined>;
  sendToTab(tabId: number, envelope: Envelope): Promise<unknown>;
  openExtensionPage(path: string): Promise<void>;
  openCapturePickerPage?(path: string): Promise<number | undefined>;
  preferVisibleDisplayCapture?: boolean;
  /** 向活动标签页的 content script 查视口（capsule.content） */
  requestViewportFromTab(tabId: number): Promise<unknown>;
  userAgent: string;
}

/** 会话持久化（IndexedDB 的薄抽象，测试用内存版）。 */
export interface SessionsApi {
  create(session: WalkthroughSession): Promise<void>;
  get(id: string): Promise<WalkthroughSession | undefined>;
  update(session: WalkthroughSession): Promise<void>;
  setStartedAt(sessionId: string, startedAt: number): Promise<void>;
  saveEvents(sessionId: string, events: CapturedEvent[]): Promise<boolean>;
  cancel(id: string): Promise<void>;
  deleteHistory?(id: string): Promise<boolean>;
  countChunks?(sessionId: string): Promise<number>;
}

/** offscreen 就绪握手的等待超时（文档加载 + 顶层 IDB 打开通常 <1s；超时视为失败）。 */
export const OFFSCREEN_READY_TIMEOUT_MS = 10_000;

export interface Wiring {
  router: RecorderRouter;
  /** 消息入口（entrypoint 挂到 runtime.onMessage） */
  onMessage(raw: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> | undefined;
  recover(): Promise<void>;
  maintainAtStartup(): Promise<void>;
  onCommand(command: string, tab?: RecordingTab): Promise<void>;
  onTabRemoved(tabId: number): Promise<void>;
  pipeline(raw: unknown, options: WorkbenchStreamOptions): Promise<unknown>;
}

interface AnalysisBinding {
  listProfiles(): Promise<unknown>;
  transcribe(
    session: WalkthroughSession,
    request: AnalysisRequest & { source: Exclude<AnalysisRequest['source'], { kind: 'local' }> },
    prepareWav: (maxDurationMs: number) => Promise<PreparedAudio>,
    signal?: AbortSignal,
  ): Promise<TranscriptSegment[]>;
  defaults?(sessionId: string): Promise<Pick<AnalysisRequest, 'source' | 'redact'>>;
  loadEvidence?(sessionId: string): Promise<CapturedEvent[]>;
  hasArtifacts?(sessionId: string): Promise<boolean>;
}

export interface ModelProxyBinding {
  listProfiles(): Promise<unknown>;
  saveProfile(profile: unknown): Promise<unknown>;
  deleteProfile(profileId: string): Promise<unknown>;
  listModels(profileId: string | ModelProfile): Promise<unknown>;
  listModelsDraft?(profile: ModelProfile): Promise<unknown>;
  probe(profileId: string | ModelProfile): Promise<unknown>;
  probeDraft?(profile: ModelProfile): Promise<unknown>;
  requestCompletion(profileId: string, body: Record<string, unknown>): Promise<unknown>;
  assignRole(role: 'asr' | 'vision' | 'reasoning', profileId: string): Promise<unknown>;
  updateCapabilities(profileId: string, patch: Record<string, unknown>): Promise<unknown>;
  getRoleAssignments(): Promise<unknown>;
}

export interface WorkbenchBinding {
  organize(raw: unknown, options?: WorkbenchStreamOptions & { events?: CapturedEvent[] }): Promise<unknown>;
  chat(raw: unknown): Promise<unknown>;
  undo(sessionId: string): Promise<unknown>;
  compactContext?(raw: unknown): Promise<unknown>;
  getRecoveryState?(sessionId: string): Promise<unknown>;
  discardRun?(sessionId: string, runId: string): Promise<unknown>;
  rewindToCheckpoint?(sessionId: string, checkpointId: string): Promise<unknown>;
  requestExtraFrame(sessionId: string, timestampMs: number, signal?: AbortSignal): Promise<unknown>;
  setExtraFrameRequester?(requester: (sessionId: string, timestampMs: number, signal?: AbortSignal) => Promise<unknown>): void;
}

export function createBackgroundWiring(
  binding: BrowserBinding,
  sessions: SessionsApi,
  estimateSalvageDurationMs: (sessionId: string) => Promise<number> = async () => 0,
  analysis?: AnalysisBinding,
  modelProxy?: ModelProxyBinding,
  workbench?: WorkbenchBinding,
): Wiring {
  const offscreen = createOffscreenManager(binding.runtime);
  const store: SessionStore = createSessionStore(binding.sessionStorage);
  const handoffs = createWorkbenchHandoffStore(binding.sessionStorage,
    async (id) => (await sessions.get(id))?.status === 'ready');
  let extraFrameBusy = false;

  /* ------------------------- offscreen 就绪握手 -------------------------
   * 真机竞态（e2e 抓到）：createDocument resolve 时 offscreen 的 main.ts 还在顶层
   * await openWalkthroughDB()，onMessage listener 尚未注册——此时发命令 Chrome 抛
   * 「Could not establish connection. Receiving end does not exist.」
   * 解法：offscreen 在 listener 注册后发 engine-ready；SW 新建文档后等它再发命令。
   *
   * 纪律（真机 bug：popup 录制中在两态间闪烁）：SW **只能有一个** runtime.onMessage
   * listener。多个 listener（哪怕辅助的对不处理消息返回 undefined）时，Chrome 的响应
   * 采纳规则会让先 resolve 为 undefined 的 async listener 抢占主 listener 的响应
   * （sendMessage 得到 null）。故 mic 回执与 engine-ready 都在下方唯一的 onMessage 里分发。 */
  let readyWaiter: (() => void) | null = null;
  let micResultHandler: ((r: MicResult) => void) | null = null;
  function waitOffscreenReady(timeoutMs = OFFSCREEN_READY_TIMEOUT_MS): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        readyWaiter = null;
        reject(new Error(`[wl:offscreen] 引擎就绪握手超时（${timeoutMs}ms）`));
      }, timeoutMs);
      readyWaiter = () => {
        clearTimeout(timer);
        readyWaiter = null;
        resolve();
      };
    });
  }

  async function ensureOffscreenReady(reason: 'USER_MEDIA' | 'DISPLAY_MEDIA' | 'BLOBS'): Promise<void> {
    const alreadyAlive = (await binding.runtime.getContexts()).some(
      (c) => c.contextType === 'OFFSCREEN_DOCUMENT',
    );
    if (alreadyAlive) {
      await offscreen.ensure(reason); // 复用已存在的文档（listener 早已注册）
      return;
    }
    const ready = waitOffscreenReady(); // 先挂等待，再创建（防止 ready 先于等待到达）
    await offscreen.ensure(reason);
    await ready;
  }

  async function loadMicGranted(): Promise<boolean> {
    if ((await binding.sessionStorage.get(MIC_KEY)) === true) return true;
    try {
      if ((await binding.localStorage?.get(MIC_KEY)) === true) {
        await binding.sessionStorage.set(MIC_KEY, true).catch(() => undefined);
        return true;
      }
    } catch {
      // localStorage 不可用时降级为重新引导
    }
    return false;
  }
  async function saveMicGranted(v: boolean): Promise<void> {
    try {
      await binding.sessionStorage.set(MIC_KEY, v);
      await binding.localStorage?.set(MIC_KEY, v);
    } catch {
      // 持久化失败不阻断（下次再引导一次是安全降级）
    }
  }

  const micBootstrap = createMicBootstrap(
    (url) => binding.openExtensionPage(url),
    (cb) => {
      // 不注册额外 listener：回执由下方唯一的 onMessage 分发到这里。
      micResultHandler = cb;
    },
  );

  const sendToOffscreen = (type: string, payload: unknown) =>
    binding.sendMessage(makeEnvelope('wl/media', type, payload));

  async function readCapturePicker() {
    return CapturePickerSessionSchema.safeParse(await binding.sessionStorage.get(CAPTURE_PICKER_KEY)).data;
  }

  async function clearCapturePicker(sessionId: string) {
    if ((await readCapturePicker())?.sessionId === sessionId) {
      await binding.sessionStorage.remove(CAPTURE_PICKER_KEY);
    }
  }

  async function sendToRecorder(type: string, payload: unknown) {
    if (type === 'start-display-capture') {
      await binding.sessionStorage.set(CAPTURE_PICKER_KEY, StartDisplayCaptureSchema.parse(payload));
    } else {
      const control = EngineControlSchema.safeParse(payload);
      const picker = await readCapturePicker();
      if (picker?.tabId !== undefined && control.data?.sessionId === picker.sessionId) {
        return binding.sendMessage(makeEnvelope(CAPTURE_PICKER_CHANNEL, type, payload));
      }
    }
    return sendToOffscreen(type, payload);
  }

  async function openCapturePicker(sessionId: string) {
    const ticket = await readCapturePicker();
    if (!ticket || ticket.sessionId !== sessionId || ticket.tabId !== undefined) {
      throw new Error('窗口录制请求已失效');
    }
    const tabId = await binding.openCapturePickerPage?.(`${CAPTURE_PICKER_PAGE}?sessionId=${sessionId}`);
    const snapshot = await store.load();
    if (tabId === undefined || snapshot?.sessionId !== sessionId || snapshot.state !== 'preparing') {
      throw new Error('无法打开独立选窗页');
    }
    await binding.sessionStorage.set(CAPTURE_PICKER_KEY, { ...ticket, tabId });
  }

  async function startVisibleDisplayCapture(request: StartDisplayCapture) {
    await binding.sessionStorage.set(CAPTURE_PICKER_KEY, StartDisplayCaptureSchema.parse(request));
    await openCapturePicker(request.sessionId);
  }

  workbench?.setExtraFrameRequester?.(async (sessionId, timestampMs, signal) => {
    signal?.throwIfAborted();
    if (extraFrameBusy || analysing || starting || maintenanceBusy) {
      throw new Error('已有录制、抽帧或处理正在进行，请稍后重试');
    }
    extraFrameBusy = true;
    let created = false;
    try {
      await recovery;
      const snapshot = await store.load();
      if (snapshot && ['preparing', 'recording', 'paused', 'processing'].includes(snapshot.state)) {
        throw new Error('请先完成当前录制');
      }
      if ((await sessions.get(sessionId))?.status !== 'ready') throw new Error('只能为已完成会话补抽帧');
      signal?.throwIfAborted();
      created = !(await binding.runtime.getContexts()).some((context) => context.contextType === 'OFFSCREEN_DOCUMENT');
      await ensureOffscreenReady('BLOBS');
      signal?.throwIfAborted();
      const result = await sendToOffscreen('extract-frame-at', { sessionId, timestampMs });
      signal?.throwIfAborted();
      return result;
    } finally {
      if (created) await offscreen.closeIfOpen().catch(() => undefined);
      extraFrameBusy = false;
    }
  });

  async function sendToCapsule(session: WalkthroughSession, type: string, payload: unknown): Promise<void> {
    if (session.tabId === undefined) return;
    // 文档导航时接收方可能尚未注册。新文档注册后主动请求 get-status。
    await binding.sendToTab(session.tabId, makeEnvelope('wl/capsule', type, payload)).catch(() => undefined);
  }

  function active(snapshot: RecorderSnapshot): boolean {
    return snapshot.state === 'recording' || snapshot.state === 'paused';
  }

  async function readMicMuted(sessionId: string): Promise<boolean> {
    const muted = SetMicMutedSchema.safeParse(await binding.sessionStorage.get(MIC_MUTED_KEY));
    return muted.success && muted.data.sessionId === sessionId && muted.data.muted;
  }

  async function capsuleState(snapshot: RecorderSnapshot, session: WalkthroughSession): Promise<CapsuleStateEvent> {
    const state = snapshot.state === 'paused' ? 'paused' :
      snapshot.state === 'recording' ? 'recording' : snapshot.state === 'failed' ? 'failed' : 'finished';
    const engine = state === 'recording' || state === 'paused' ? await getEngineStatus() : null;
    return {
      state,
      sessionId: session.id,
      startedAt: session.startedAt,
      durationMs: engine?.sessionId === session.id ? engine.durationMs : undefined,
      micMuted: await readMicMuted(session.id),
      detail: snapshot.detail,
    };
  }

  async function getEngineStatus(): Promise<{ sessionId: string; state: string; durationMs?: number } | null> {
    try {
      const picker = await readCapturePicker();
      let response: unknown;
      if (picker?.tabId !== undefined) {
        response = await sendToRecorder('get-engine-status', { sessionId: picker.sessionId });
        const current = await store.load();
        if (current?.state !== 'preparing' && typeof response === 'object' && response !== null &&
            'state' in response && response.state === 'preparing') return null;
      } else {
        const alive = (await binding.runtime.getContexts()).some((context) => context.contextType === 'OFFSCREEN_DOCUMENT');
        if (!alive) return null;
        response = await sendToOffscreen('get-engine-status', {});
      }
      if (typeof response !== 'object' || response === null ||
          !('sessionId' in response) || typeof response.sessionId !== 'string' ||
          !('state' in response) || typeof response.state !== 'string') return null;
      const duration = 'durationMs' in response ? response.durationMs : undefined;
      return {
        sessionId: response.sessionId,
        state: response.state,
        durationMs: typeof duration === 'number' && Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : undefined,
      };
    } catch {
      return null;
    }
  }

  async function currentCapsuleState(snapshot: RecorderSnapshot, session: WalkthroughSession): Promise<CapsuleStateEvent | undefined> {
    const state = await capsuleState(snapshot, session);
    const latest = await store.load();
    if (latest?.sessionId !== snapshot.sessionId || latest?.state !== snapshot.state || latest.updatedAt !== snapshot.updatedAt) return;
    return state;
  }

  async function notifyCapsule(snapshot: RecorderSnapshot): Promise<void> {
    if (!snapshot.sessionId || snapshot.state === 'idle' || snapshot.state === 'preparing') return;
    const session = await sessions.get(snapshot.sessionId);
    if (session?.tabId === undefined) return;
    const payload = await currentCapsuleState(snapshot, session);
    if (payload) await sendToCapsule(session, 'set-state', payload);
  }

  const deps: RouterDeps = {
    async saveSnapshot(snapshot) {
      await store.save(snapshot);
      await notifyCapsule(snapshot);
    },
    loadSnapshot: () => store.load(),
    transition,
    ensureOffscreen: (reason) => ensureOffscreenReady(reason),
    closeOffscreen: () => offscreen.closeIfOpen(),
    sendToOffscreen: async (type, payload) => { await sendToRecorder(type, payload); },
    startVisibleDisplayCapture: binding.preferVisibleDisplayCapture ? startVisibleDisplayCapture : undefined,
    openCapturePicker: binding.openCapturePickerPage ? openCapturePicker : undefined,
    clearCapturePicker,
    sendToPanel: async (type, payload) => {
      await binding.sendMessage(makeEnvelope('wl/panel', type, payload)).catch(() => undefined);
    },
    onEngineEvent: () => {},
    createSession: async (input) => {
      const outputTemplateSnapshot = binding.getOutputTemplates
        ? resolveOutputTemplate(await binding.getOutputTemplates(), input.outputTemplateId)
        : undefined;
      const session: WalkthroughSession = {
        id: crypto.randomUUID(),
        title: '未命名会话',
        mode: input.mode,
        outputTemplateId: outputTemplateSnapshot?.id ?? input.outputTemplateId,
        outputTemplateSnapshot,
        userGoalPrompt: input.userGoalPrompt ?? '',
        pageContext: input.pageContext,
        tabId: input.mode === 'tab' ? input.targetTabId : undefined,
        startedAt: Date.now(),
        durationMs: 0,
        status: 'recording',
      };
      await sessions.create(session);
      return { id: session.id };
    },
    setRecordingStart: (id, startedAt) => sessions.setStartedAt(id, startedAt),
    finalizeSession: async (id, durationMs, pauses) => {
      const s = await sessions.get(id);
      if (s) {
        await sessions.update({
          ...s,
          title: resolveFinishSessionTitle(s),
          durationMs,
          pauses,
          endedAt: Date.now(),
          status: 'ready',
        });
      }
    },
    cancelSession: (id) => sessions.cancel(id),
    getEngineStatus,
    countSessionChunks: (id) => sessions.countChunks?.(id) ?? Promise.resolve(0),
    runTabCountdown: async (sessionId, targetTabId, seconds) => {
      const countdownId = crypto.randomUUID();
      const notify = (beat: number) =>
        binding.sendToTab(
          targetTabId,
          makeEnvelope('wl/capsule', 'recording-countdown', { id: countdownId, beat }),
        ).catch(() => undefined);
      try {
        for (let beat = seconds; beat >= 1; beat -= 1) {
          const current = await store.load();
          if (current?.sessionId !== sessionId || current.state !== 'preparing') return 'cancel';
          const decision = await notify(beat);
          if (decision === 'cancel') return 'cancel';
          if (decision === 'skip') return 'skip';
          for (let step = 0; step < 4; step += 1) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            const latest = await store.load();
            if (latest?.sessionId !== sessionId || latest.state !== 'preparing') return 'cancel';
            if (step < 3) {
              const pollDecision = await notify(beat);
              if (pollDecision === 'cancel') return 'cancel';
              if (pollDecision === 'skip') return 'skip';
            }
          }
        }
        const finalDecision = await notify(0);
        return finalDecision === 'cancel' ? 'cancel' : 'continue';
      } finally {
        void notify(0);
      }
    },
    estimateSalvageDurationMs: estimateSalvageDurationMs ?? (async () => 0),
    micBootstrap: async () => {
      if (await loadMicGranted()) return; // 已授权过：跳过引导（I-4）
      await micBootstrap();
    },
    buildPageContext: async (targetTabId) => {
      const tab = targetTabId === undefined ? await binding.queryActiveTab() : await binding.getTab(targetTabId);
      const tabId = canUsePageCapture(tab.url) ? tab.id : undefined;
      const pageContext = await buildPageContext(
        tab,
        async () => tabId === undefined ? undefined : binding.requestViewportFromTab(tabId),
        undefined,
        binding.userAgent,
      );
      return { ...pageContext, tabId };
    },
    openPage: (url) => binding.openExtensionPage(url),
  };

  const router = createRecorderRouter(deps);

  let recovery: Promise<void> | undefined;
  let analysing = false;
  const pipelineSessions = new Set<string>();
  let starting = 0;
  let maintenanceBusy = false;
  const extensionOrigin = `chrome-extension://${binding.extensionId}/`;
  const controlTypes = new Set(['pause', 'resume', 'finish', 'cancel', 'set-mic-muted']);

  async function runSettingsMaintenance(action: z.infer<typeof StorageMaintenanceRequestSchema>['action']) {
    if (!binding.settings) return { ok: false, error: '本地数据维护不可用。' };
    if (action === 'estimate') return binding.settings.maintain(action);
    if (maintenanceBusy) return { ok: false, error: '另一个本地数据操作正在运行。' };
    maintenanceBusy = true;
    try {
      await recovery;
      const snapshot = await store.load();
      if (analysing || extraFrameBusy || starting || pipelineSessions.size > 0 ||
          (snapshot && ['preparing', 'recording', 'paused', 'processing'].includes(snapshot.state))) {
        return { ok: false, error: '请先完成录制或整理，再清理本地数据。' };
      }
      return await binding.settings.maintain(action);
    } finally {
      maintenanceBusy = false;
    }
  }

  async function manageWhisperCache(clear: boolean) {
    if (!binding.settings) return { ok: false, error: '模型缓存不可用。' };
    if (clear && (analysing || maintenanceBusy)) return { ok: false, error: '请等待当前处理结束。' };
    try {
      if (!clear) return await binding.settings.cacheStatus();
      maintenanceBusy = true;
      await binding.settings.clearCache();
      return { ok: true };
    } catch {
      return { ok: false, error: '无法访问本地模型缓存。' };
    } finally {
      if (clear) maintenanceBusy = false;
    }
  }

  async function offerHandoff(sessionId: string, windowId?: number, open = true) {
    if (windowId === undefined || windowId < 0) return;
    if (await binding.autoOpenWorkbench?.() === false) return;
    if (open) void binding.openWorkbench?.(windowId).catch(() => undefined);
    await handoffs.offer(sessionId, windowId);
  }

  let analysisProgress: { requestId: string; sessionId: string; frames(): void } | undefined;

  async function runAnalysis(
    raw: unknown,
    signal?: AbortSignal,
    report?: (stage: 'transcribe' | 'keyframes', message: string) => void,
  ): Promise<AnalysisResult> {
    const request = AnalysisRequestSchema.safeParse(raw);
    if (!request.success) return { ok: false, error: '会话或转写配置无效' };
    if (!analysis || analysing || extraFrameBusy || starting || maintenanceBusy) return { ok: false, error: '已有录制、处理或本地数据操作正在进行，请稍后重试' };
    analysing = true;
    let usedOffscreen = false;
    let activeArtifactRequest: { sessionId: string; requestId: string } | undefined;
    let cancellation: Promise<unknown> | undefined;
    const stopArtifacts = () => {
      if (activeArtifactRequest) {
        cancellation = sendToOffscreen('cancel-artifact-processing', activeArtifactRequest).catch(() => undefined);
      }
    };
    signal?.addEventListener('abort', stopArtifacts, { once: true });
    try {
      await recovery;
      signal?.throwIfAborted();
      const snapshot = await store.load();
      if (snapshot && ['preparing', 'recording', 'paused', 'processing'].includes(snapshot.state)) {
        return { ok: false, error: '请先完成当前录制' };
      }
      const { sessionId, source } = request.data;
      const session = await sessions.get(sessionId);
      if (session?.status !== 'ready') return { ok: false, error: '只能处理已完成的录制' };
      async function prepareOffscreen() {
        signal?.throwIfAborted();
        if (usedOffscreen) return;
        usedOffscreen = true;
        await ensureOffscreenReady('BLOBS');
        signal?.throwIfAborted();
      }

      report?.('transcribe', '正在转写录制音轨');
      const transcripts = source.kind === 'local' ? undefined :
        await analysis.transcribe(session, { ...request.data, source }, async (maxDurationMs) => {
          await prepareOffscreen();
          const raw = await sendToOffscreen('prepare-asr-audio', { sessionId, maxDurationMs });
          const prepared = PreparedAudioSchema.safeParse(raw);
          if (!prepared.success) throw new Error('无法将麦克风音轨转换为 WAV');
          if (prepared.data.some(({ url }) => !url.startsWith(`blob:${extensionOrigin}`))) {
            throw new Error('WAV 来源无效');
          }
          return prepared.data;
        }, signal);
      await prepareOffscreen();
      const requestId = crypto.randomUUID();
      if (report) analysisProgress = {
        requestId, sessionId, frames: () => report('keyframes', '正在提取并标注关键帧'),
      };
      signal?.throwIfAborted();
      activeArtifactRequest = { requestId, sessionId };
      const response = AnalysisResultSchema.safeParse(
        await sendToOffscreen('process-artifacts', { sessionId, transcripts, requestId }),
      );
      signal?.throwIfAborted();
      return response.success ? response.data : { ok: false, error: '录制处理未返回结果，请重试' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '录制处理失败' };
    } finally {
      analysisProgress = undefined;
      signal?.removeEventListener('abort', stopArtifacts);
      await cancellation;
      if (usedOffscreen) await offscreen.closeIfOpen().catch(() => undefined);
      analysing = false;
    }
  }

  const executePipeline = createWorkbenchPipeline({
    async prepare({ sessionId, reprocess, asrSource, asrRedact }, report, signal) {
      if (!analysis?.defaults) return { ok: false, error: '语音转写配置不可用' };
      if (!reprocess && !asrSource && asrRedact === undefined && await analysis.hasArtifacts?.(sessionId)) {
        report('transcribe', '使用已完成的转写');
        report('keyframes', '使用已提取的关键帧');
        return { ok: true };
      }
      if (asrSource && asrRedact !== undefined) return runAnalysis({ sessionId, source: asrSource, redact: asrRedact }, signal, report);
      const defaults = await analysis.defaults(sessionId);
      return runAnalysis({ sessionId, source: asrSource ?? defaults.source, redact: asrRedact ?? defaults.redact }, signal, report);
    },
    associate: ({ sessionId }) => analysis?.loadEvidence?.(sessionId) ?? Promise.resolve([]),
    organize: (request, options, evidence) => workbench?.organize(request, {
      ...options, events: Array.isArray(evidence) ? evidence : undefined,
    }) ?? Promise.resolve({ ok: false, error: '模型整理服务不可用' }),
  });

  async function ownedSession(
    sender: chrome.runtime.MessageSender,
    sessionId?: string,
  ): Promise<{ snapshot: RecorderSnapshot; session: WalkthroughSession } | undefined> {
    if (sender.frameId !== 0 || sender.tab?.id === undefined || !canUsePageCapture(sender.url)) return;
    await recovery;
    const snapshot = await store.load();
    if (!snapshot?.sessionId || (sessionId !== undefined && sessionId !== snapshot.sessionId)) return;
    const session = await sessions.get(snapshot.sessionId);
    if (!session || session.tabId !== sender.tab.id) return;
    return { snapshot, session };
  }

  async function handleCommand(command: string, commandTab?: RecordingTab): Promise<void> {
    await recovery;
    const snapshot = (await store.load()) ?? makeSnapshot('idle');

    if (command === 'toggle-pause') {
      if (snapshot.state === 'recording' || snapshot.state === 'paused') {
        await router.handle(makeEnvelope(
          'wl/panel',
          snapshot.state === 'recording' ? 'pause' : 'resume',
          { sessionId: snapshot.sessionId },
        ));
      }
      return;
    }

    if (command === 'mark-moment') {
      if (!snapshot.sessionId || !active(snapshot)) return;
      const engine = await getEngineStatus();
      if (!engine || engine.sessionId !== snapshot.sessionId || !active({ ...snapshot, state: engine.state as RecorderSnapshot['state'] })) return;
      const session = await sessions.get(snapshot.sessionId);
      if (!session || session.status !== 'recording') return;
      const timestampMs = Math.max(0, Math.round(engine.durationMs ?? Date.now() - session.startedAt));
      await sessions.saveEvents(snapshot.sessionId, [{
        id: crypto.randomUUID(),
        sessionId: snapshot.sessionId,
        timestampMs,
        kind: 'manual_mark',
      }]);
      const toastText = `已打点 · ${formatElapsedMs(timestampMs)}`;
      const targetTabId = session.tabId ?? commandTab?.id;
      if (targetTabId !== undefined) {
        await binding.sendToTab(
          targetTabId,
          makeEnvelope('wl/capsule', 'mark-toast', { sessionId: snapshot.sessionId, text: toastText }),
        ).catch(() => undefined);
      }
      return;
    }

    if (command !== 'toggle-recording') return;
    if (snapshot.state === 'recording' || snapshot.state === 'paused') {
      if (snapshot.sessionId) {
        const recordingWindow = commandTab?.windowId ?? (await binding.queryActiveTab()).windowId;
        await offerHandoff(snapshot.sessionId, recordingWindow);
        await router.handle(makeEnvelope('wl/panel', 'finish', { sessionId: snapshot.sessionId, reason: 'finish' }));
      }
      return;
    }
    if (active(snapshot) || starting > 0 || analysing || extraFrameBusy || maintenanceBusy) return;
    const tab = commandTab ?? await binding.queryActiveTab();
    if (tab.id === undefined || !canUsePageCapture(tab.url)) return;

    starting += 1;
    try {
      // The stream ID expires within seconds, so obtain consent before requesting it.
      if (!(await loadMicGranted())) {
        await binding.openExtensionPage('/permissions.html');
        return;
      }
      const outputTemplateId = await binding.getRecordingTemplateId?.() ?? 'builtin:walkthrough-review';
      const streamId = await binding.getTabCaptureStreamId(tab.id);
      await router.handle(makeEnvelope('wl/panel', 'start-session', {
        mode: 'tab',
        targetTabId: tab.id,
        streamId,
        outputTemplateId,
      }));
    } finally {
      starting -= 1;
    }
  }

  async function handleEngineEvent(env: Envelope, senderWindowId?: number): Promise<void> {
    await recovery;
    const payload = ENGINE_EVENT_SCHEMAS[env.type]?.safeParse(env.payload);
    if (!payload?.success) return;
    const snapshot = await store.load();
    const { sessionId } = EngineControlSchema.parse(payload.data);
    if (snapshot?.sessionId !== sessionId) return;
    if (env.type === 'mic-device-fallback') {
      await binding.sessionStorage.set(MIC_FALLBACK_KEY, { sessionId });
      return;
    }
    if (env.type === 'audio-level' || env.type === 'mic-muted' || env.type === 'live-caption') {
      if (!active(snapshot)) return;
      const session = await sessions.get(sessionId);
      if (env.type === 'mic-muted') await binding.sessionStorage.set(MIC_MUTED_KEY, payload.data);
      if (session) await sendToCapsule(session, env.type, payload.data);
      return;
    }
    const nativeStopEnding = env.type === 'recording-finished' && active(snapshot);
    if (env.type === 'engine-error') {
      const errPayload = payload.data as { code?: string; message?: string };
      if (
        errPayload.code === 'mic-denied' ||
        /NotAllowedError|Permission denied|Permission dismissed|麦克风.*拒绝/i.test(errPayload.message ?? '')
      ) {
        await saveMicGranted(false);
      }
    }
    await router.handleEngineEvent(env);
    if (nativeStopEnding) {
      const session = await sessions.get(sessionId);
      let windowId = senderWindowId;
      if (windowId === undefined && session?.tabId !== undefined) {
        windowId = (await binding.getTab(session.tabId).catch(() => undefined))?.windowId;
      }
      if (windowId === undefined) {
        windowId = (await binding.queryActiveTab().catch(() => undefined))?.windowId;
      }
      await offerHandoff(sessionId, windowId, true);
    }
  }

  async function handleCapturePickerEvent(env: Envelope, sender: chrome.runtime.MessageSender) {
    if (sender.frameId !== 0 || !ENGINE_EVENT_SCHEMAS[env.type]) return;
    const ticket = await readCapturePicker();
    if (ticket?.tabId === undefined || sender.tab?.id !== ticket.tabId ||
        sender.url !== `${extensionOrigin}${CAPTURE_PICKER_PAGE}?sessionId=${ticket.sessionId}` ||
        EngineControlSchema.safeParse(env.payload).data?.sessionId !== ticket.sessionId) return;
    if (env.type === 'engine-error' && typeof env.payload === 'object' && env.payload !== null &&
        'code' in env.payload && env.payload.code === CAPTURE_PICKER_UNAVAILABLE) {
      await handleEngineEvent({ ...env, payload: { ...env.payload, code: 'start-failed' } }, sender.tab?.windowId);
      return;
    }
    await handleEngineEvent(env, sender.tab?.windowId);
  }

  async function handleContentMessage(env: Envelope, sender: chrome.runtime.MessageSender): Promise<unknown> {
    if (env.channel === 'session/*') {
      const batch = EventsBatchSchema.safeParse(env.payload);
      if (!batch.success) return;
      const owned = await ownedSession(sender, batch.data.sessionId);
      if (owned && (active(owned.snapshot) || owned.snapshot.state === 'processing' || owned.snapshot.state === 'ready')) {
        return (await sessions.saveEvents(batch.data.sessionId, batch.data.events)) || undefined;
      }
    } else if (env.channel === 'wl/capsule' && env.type === 'get-status') {
      const owned = await ownedSession(sender);
      if (owned && active(owned.snapshot)) return currentCapsuleState(owned.snapshot, owned.session);
    } else if (env.channel === 'wl/capsule' && env.type === 'capture-annotation') {
      const request = AnnotationCaptureRequestSchema.safeParse(env.payload);
      if (!request.success) return;
      const owned = await ownedSession(sender, request.data.sessionId);
      if (!owned || !active(owned.snapshot)) return;
      const result = AnnotationCaptureResultSchema.safeParse(await sendToRecorder(env.type, request.data));
      if (result.success) return result.data;
    } else if (env.channel === 'wl/panel' && controlTypes.has(env.type)) {
      const command = EngineControlSchema.safeParse(env.payload);
      if (!command.success) return;
      const owned = await ownedSession(sender, command.data.sessionId);
      if (owned && active(owned.snapshot)) {
        if (env.type === 'finish') await offerHandoff(command.data.sessionId, sender.tab?.windowId);
        return router.handle(env);
      }
    }
  }

  return {
    router,
    async pipeline(raw, options) {
      const request = WorkbenchPipelineRequestSchema.safeParse(raw);
      if (!request.success) return { ok: false, error: '整理请求无效' };
      if (maintenanceBusy) return { ok: false, error: '正在维护本地数据，请稍后再整理' };
      const { sessionId } = request.data;
      if (pipelineSessions.has(sessionId)) return { ok: false, error: '此会话已在整理中' };
      pipelineSessions.add(sessionId);
      try {
        return await executePipeline(request.data, options);
      } finally {
        pipelineSessions.delete(sessionId);
      }
    },
    recover() {
      recovery ??= router.recover();
      return recovery;
    },
    async maintainAtStartup() {
      await runSettingsMaintenance('purge');
    },
    onCommand(command, tab) {
      return handleCommand(command, tab);
    },
    async onTabRemoved(tabId) {
      const picker = await readCapturePicker();
      if (picker?.tabId !== tabId) return;
      await recovery;
      await clearCapturePicker(picker.sessionId);
      await router.capturePickerClosed(picker.sessionId);
    },
    onMessage(raw, sender) {
      let env: Envelope;
      try {
        env = parseEnvelope(raw);
      } catch {
        return undefined;
      }
      if (sender.id !== binding.extensionId) return undefined;

      if (env.channel === 'wl/media' && sender.url === `${extensionOrigin}offscreen.html`) {
        if (env.type === 'analysis-keepalive') return undefined;
        if (env.type === 'analysis-stage') {
          const parsed = AnalysisStageEventSchema.safeParse(env.payload);
          if (parsed.success && analysisProgress?.requestId === parsed.data.requestId &&
            analysisProgress.sessionId === parsed.data.sessionId) analysisProgress.frames();
          return undefined;
        }
        if (env.type === 'engine-ready') {
          if (ENGINE_EVENT_SCHEMAS['engine-ready']?.safeParse(env.payload).success) readyWaiter?.();
          return undefined;
        }
        if (!ENGINE_EVENT_SCHEMAS[env.type]) return undefined;
        return handleEngineEvent(env);
      }
      if (env.channel === 'wl/media' && sender.url?.startsWith(`${extensionOrigin}${CAPTURE_PICKER_PAGE}?`)) {
        return handleCapturePickerEvent(env, sender);
      }

      if (env.channel === 'wl/panel' && sender.url?.startsWith(extensionOrigin)) {
        const baseSenderUrl = sender.url.split('#', 1)[0];
        const isOptionsPage = baseSenderUrl === `${extensionOrigin}options.html`;
        const isSidepanelPage = baseSenderUrl === `${extensionOrigin}sidepanel.html`;
        if ((isOptionsPage || isSidepanelPage) && binding.settings && env.type === 'settings-storage-maintenance') {
          const request = StorageMaintenanceRequestSchema.safeParse(env.payload);
          if (request.success && (isOptionsPage || request.data.action === 'estimate')) {
            return runSettingsMaintenance(request.data.action);
          }
          return undefined;
        }
        if (isOptionsPage && binding.settings) {
          if (env.type === 'test-asr-settings') return binding.settings.testAsr(env.payload);
          if (env.type === 'get-local-whisper-cache' || env.type === 'clear-local-whisper-cache') {
            return z.strictObject({}).safeParse(env.payload).success
              ? manageWhisperCache(env.type === 'clear-local-whisper-cache') : undefined;
          }
        }
        if (env.type === 'analysis-keepalive') return undefined;
        if (env.type === 'mic-permission-result') {
          if (sender.url !== `${extensionOrigin}permissions.html`) return undefined;
          const parsed = MicPermissionResultSchema.safeParse(env.payload);
          if (parsed.success) {
            void saveMicGranted(parsed.data.granted);
            micResultHandler?.(parsed.data);
          }
          return undefined;
        }
        if (env.type === 'process-session' || env.type === 'list-asr-profiles') {
          if (sender.url !== `${extensionOrigin}sidepanel.html` || !analysis) return undefined;
          if (env.type === 'process-session') return runAnalysis(env.payload);
          return analysis.listProfiles();
        }
        if (env.type === 'claim-workbench-handoff' && sender.url === `${extensionOrigin}sidepanel.html`) {
          const request = WorkbenchHandoffRequestSchema.safeParse(env.payload);
          if (!request.success) return undefined;
          return (async () => {
            const windowId = sender.tab?.windowId ?? await binding.getSenderWindowId?.(sender);
            if (request.data.windowId !== windowId) return undefined;
            return handoffs.claim(windowId);
          })();
        }
        if (env.type === 'delete-history-session' && sender.url === `${extensionOrigin}sidepanel.html`) {
          const request = EngineControlSchema.safeParse(env.payload);
          if (!request.success || analysing || extraFrameBusy || pipelineSessions.has(request.data.sessionId)) return Promise.resolve(false);
          return sessions.deleteHistory?.(request.data.sessionId) ?? Promise.resolve(false);
        }
        if (env.type === 'finish') {
          const request = EngineControlSchema.extend(WorkbenchHandoffRequestSchema.shape).safeParse(env.payload);
          const fromPopup = sender.url === `${extensionOrigin}popup.html`;
          const fromPicker = sender.url?.startsWith(`${extensionOrigin}${CAPTURE_PICKER_PAGE}?`);
          if ((fromPopup || fromPicker) && request.success) {
            return Promise.resolve(recovery).then(async () => {
              if (fromPicker) {
                const picker = await readCapturePicker();
                if (!picker || picker.tabId !== sender.tab?.id || picker.sessionId !== request.data.sessionId) return;
              }
              const snapshot = await store.load();
              if (snapshot?.sessionId === request.data.sessionId && active(snapshot)) {
                const windowId = sender.tab?.windowId ?? await binding.getSenderWindowId?.(sender);
                if (windowId === request.data.windowId) await offerHandoff(request.data.sessionId, windowId, false);
              }
              return router.handle(env);
            });
          }
        }
        if (env.type === 'list-model-profiles' &&
          (sender.url === `${extensionOrigin}sidepanel.html` ||
            sender.url === `${extensionOrigin}popup.html` ||
            isOptionsPage) && modelProxy) {
          return modelProxy.listProfiles();
        }
        if (env.type === 'manual-mark') {
          const request = ManualMarkCommandSchema.safeParse(env.payload);
          if (!request.success) return Promise.resolve({ ok: false });
          return Promise.resolve(recovery).then(async () => {
            const snapshot = await store.load();
            if (!snapshot || snapshot.sessionId !== request.data.sessionId || !active(snapshot)) {
              return { ok: false };
            }
            const session = await sessions.get(snapshot.sessionId);
            if (!session || session.status !== 'recording') return { ok: false };
            const engine = await getEngineStatus();
            const timestampMs = Math.max(0, Math.round(engine?.durationMs ?? Date.now() - session.startedAt));
            const tag = request.data.tag?.trim() || undefined;
            await sessions.saveEvents(snapshot.sessionId, [{
              id: crypto.randomUUID(),
              sessionId: snapshot.sessionId,
              timestampMs,
              kind: 'manual_mark',
              ...(tag ? { value: tag } : {}),
            }]);
            const text = tag
              ? `已打点 [${tag}] · ${formatElapsedMs(timestampMs)}`
              : `已打点 · ${formatElapsedMs(timestampMs)}`;
            await sendToCapsule(session, 'mark-toast', { sessionId: snapshot.sessionId, text });
            return { ok: true, timestampMs, text };
          });
        }
        if (env.type === 'get-model-roles' && sender.url === `${extensionOrigin}sidepanel.html` && modelProxy) {
          return modelProxy.getRoleAssignments();
        }
        if (workbench && sender.url === `${extensionOrigin}sidepanel.html`) {
          if (env.type === 'organize-session') {
            const parsed = WorkbenchOrganizeRequestSchema.safeParse(env.payload);
            return parsed.success ? workbench.organize(parsed.data) : Promise.resolve({ ok: false, error: '工作台请求无效' });
          }
          if (env.type === 'workbench-chat') {
            const parsed = WorkbenchChatRequestSchema.safeParse(env.payload);
            return parsed.success ? workbench.chat(parsed.data) : Promise.resolve({ ok: false, error: '工作台请求无效' });
          }
          if (env.type === 'undo-workbench') {
            const parsed = WorkbenchUndoRequestSchema.safeParse(env.payload);
            return parsed.success ? workbench.undo(parsed.data.sessionId) : Promise.resolve({ ok: false, error: '撤销请求无效' });
          }
          if (env.type === 'compact-workbench-context' && workbench.compactContext) {
            const parsed = WorkbenchCompactRequestSchema.safeParse(env.payload);
            return parsed.success
              ? workbench.compactContext(parsed.data)
              : Promise.resolve({ ok: false, error: '上下文压缩请求无效' });
          }
          if (env.type === 'get-workbench-recovery' && workbench.getRecoveryState) {
            const parsed = WorkbenchUndoRequestSchema.safeParse(env.payload);
            return parsed.success
              ? workbench.getRecoveryState(parsed.data.sessionId)
              : Promise.resolve({ checkpoints: [] });
          }
          if (env.type === 'discard-workbench-run' && workbench.discardRun) {
            const parsed = WorkbenchDiscardRunRequestSchema.safeParse(env.payload);
            return parsed.success
              ? workbench.discardRun(parsed.data.sessionId, parsed.data.runId)
              : Promise.resolve({ ok: false, error: '参数无效' });
          }
          if (env.type === 'rewind-workbench-checkpoint' && workbench.rewindToCheckpoint) {
            const parsed = WorkbenchRewindRequestSchema.safeParse(env.payload);
            return parsed.success
              ? workbench.rewindToCheckpoint(parsed.data.sessionId, parsed.data.checkpointId)
              : Promise.resolve({ ok: false, error: '回溯请求无效' });
          }
          if (env.type === 'request-extra-frame') {
            const parsed = ExtraFrameRequestSchema.safeParse(env.payload);
            if (!parsed.success) return undefined;
            return workbench.requestExtraFrame(parsed.data.sessionId, parsed.data.timestampMs);
          }
        }
        if (modelProxy && isOptionsPage) {
          if (env.type === 'delete-model-profile') {
            const parsed = ModelProfileIdSchema.safeParse(env.payload);
            return parsed.success ? modelProxy.deleteProfile(parsed.data.profileId) : Promise.resolve({ ok: false, error: '模型配置无效' });
          }
          if (env.type === 'save-model-profile') {
            const parsed = SaveModelProfileRequestSchema.safeParse(env.payload);
            return parsed.success ? modelProxy.saveProfile(parsed.data) : Promise.resolve({ ok: false, error: '模型配置无效' });
          }
          if (env.type === 'list-models-draft') {
            const parsed = ListModelsDraftRequestSchema.safeParse(env.payload);
            if (!parsed.success) return undefined;
            const draft = parsed.data.draft;
            const result = modelProxy.listModelsDraft?.(draft) ?? modelProxy.listModels(draft);
            return result.catch((error: unknown) => ({
              ok: false, error: error instanceof Error ? error.message : '无法拉取模型列表',
            }));
          }
          if (env.type === 'probe-model-draft') {
            const parsed = ProbeModelDraftRequestSchema.safeParse(env.payload);
            if (!parsed.success) return undefined;
            const draft = parsed.data.draft;
            return modelProxy.probeDraft?.(draft) ?? undefined;
          }
          if (env.type === 'list-models') {
            const parsed = ModelListRequestSchema.safeParse(env.payload);
            return parsed.success ? modelProxy.listModels(parsed.data.profileId) : undefined;
          }
          if (env.type === 'probe-model') {
            const parsed = ModelProbeRequestSchema.safeParse(env.payload);
            return parsed.success ? modelProxy.probe(parsed.data.profileId) : undefined;
          }
          if (env.type === 'model-completion') {
            const parsed = ModelCompletionRequestSchema.safeParse(env.payload);
            return parsed.success ? modelProxy.requestCompletion(parsed.data.profileId, parsed.data.body) : undefined;
          }
          if (env.type === 'assign-model-role') {
            const parsed = ModelRoleAssignmentSchema.safeParse(env.payload);
            return parsed.success ? modelProxy.assignRole(parsed.data.role, parsed.data.profileId) : undefined;
          }
          if (env.type === 'update-model-capabilities') {
            const parsed = ModelProfileIdSchema.extend({ patch: z.record(z.string(), z.unknown()) }).safeParse(env.payload);
            return parsed.success ? modelProxy.updateCapabilities(parsed.data.profileId, parsed.data.patch) : undefined;
          }
          if (env.type === 'get-model-roles') return modelProxy.getRoleAssignments();
        }
        if (env.type === 'start-session') {
          if (analysing || extraFrameBusy || maintenanceBusy) return Promise.resolve({ detail: '正在处理录制或维护本地数据，请稍后开始新录制' });
          starting += 1;
          return Promise.resolve(recovery).then(() => router.handle(env)).finally(() => { starting -= 1; });
        }
        if (env.type === 'get-status') {
          return Promise.resolve(recovery).then(async () => {
            const status = await router.handle(env);
            const sessionId = EngineControlSchema.safeParse(status).data?.sessionId;
            if (!sessionId) return status;
            const session = await sessions.get(sessionId);
            const fallback = EngineControlSchema.safeParse(await binding.sessionStorage.get(MIC_FALLBACK_KEY)).data;
            const micMuted = await readMicMuted(sessionId);
            return {
              ...status as object,
              mode: session?.mode,
              micMuted,
              micDeviceFallback: fallback?.sessionId === sessionId,
            };
          });
        }
        return Promise.resolve(recovery).then(() => router.handle(env));
      }

      if ((env.channel === 'session/*' && env.type === 'events-batch') ||
          (env.channel === 'wl/capsule' && (env.type === 'get-status' || env.type === 'capture-annotation')) ||
          (env.channel === 'wl/panel' && controlTypes.has(env.type))) {
        return handleContentMessage(env, sender);
      }
      return undefined;
    },
  };
}
