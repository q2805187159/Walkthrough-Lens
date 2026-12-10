/**
 * Background 消息路由（wl/panel 命令 + wl/media 引擎事件装配）。
 *
 * 职责：把 zod 信封命令翻译为状态机迁移 + offscreen/引擎动作 + session 持久化。
 * 入站第一道闸是 parseEnvelope（M15 兑现：未校验消息一律丢弃并 warn）。
 * 纯编排（浏览器绑定全注入）——TDD 见 tests/router.test.ts。
 */
import {
  ENGINE_EVENT_SCHEMAS,
  EngineControlSchema,
  EngineErrorEventSchema,
  MicPermissionResultSchema,
  RecordingFinishedEventSchema,
  RecordingStartedEventSchema,
  SetMicMutedSchema,
  StartSessionSchema,
  StopSessionSchema,
  parseEnvelope,
  type Envelope,
  type StartDisplayCapture,
} from '../shared/protocol';
import { CAPTURE_PICKER_CANCELLED, CAPTURE_PICKER_UNAVAILABLE } from '../shared/capturePickerProtocol';
import { reconcileOnStartup } from './recovery';
import {
  makeSnapshot,
  type RecorderEvent,
  type RecorderSnapshot,
  type RecorderState,
} from '../state/recorderState';
import type { PageContext, RecordingPause } from '../types/schema';

export interface RouterDeps {
  saveSnapshot(snap: RecorderSnapshot): Promise<void>;
  loadSnapshot(): Promise<RecorderSnapshot | null>;
  transition(state: RecorderState, event: RecorderEvent): RecorderState;
  ensureOffscreen(reason: 'USER_MEDIA' | 'DISPLAY_MEDIA'): Promise<void>;
  closeOffscreen(): Promise<void>;
  sendToOffscreen(type: string, payload: unknown): Promise<void>;
  startVisibleDisplayCapture?(request: StartDisplayCapture): Promise<void>;
  openCapturePicker?(sessionId: string): Promise<void>;
  clearCapturePicker?(sessionId: string): Promise<void>;
  sendToPanel(type: string, payload: unknown): Promise<void>;
  onEngineEvent(cb: (env: Envelope) => void): void;
  createSession(input: {
    mode: 'tab' | 'screen';
    outputTemplateId: string;
    userGoalPrompt?: string;
    pageContext: PageContext;
    targetTabId?: number;
  }): Promise<{ id: string }>;
  setRecordingStart?(sessionId: string, startedAt: number): Promise<void>;
  finalizeSession(id: string, durationMs: number, pauses?: RecordingPause[]): Promise<void>;
  cancelSession(id: string): Promise<void>;
  micBootstrap(): Promise<void>;
  getEngineStatus(): Promise<{ sessionId: string; state: string; durationMs?: number } | null>;
  countSessionChunks?(sessionId: string): Promise<number>;
  runTabCountdown?(sessionId: string, targetTabId: number, seconds: number): Promise<'continue' | 'skip' | 'cancel'>;
  /** M-3：salvage 时估计已录时长（按最后分片时间戳）。 */
  estimateSalvageDurationMs(sessionId: string): Promise<number>;
  /** 创建会话前采集页面上下文（viewport 由 content script 上报，兜底屏幕尺寸）。 */
  buildPageContext(targetTabId?: number): Promise<PageContext & { tabId?: number }>;
  openPage(url: string): Promise<void>;
}

export interface RecorderRouter {
  handle(raw: unknown): Promise<unknown>;
  handleEngineEvent(raw: unknown): Promise<void>;
  capturePickerClosed(sessionId: string): Promise<void>;
  recover(): Promise<void>;
}

export function createRecorderRouter(deps: RouterDeps): RecorderRouter {
  let snapshot: RecorderSnapshot = makeSnapshot('idle');
  let micGrantedFlag = false;
  let capturePickerRequestedFor: string | undefined;
  let finalizingSessionId: string | undefined;
  /** 活动态：此时不接受新的 start-session（防重复录制/active stream 冲突）。 */
  const ACTIVE_STATES = new Set<RecorderState>(['preparing', 'recording', 'paused', 'processing']);

  async function apply(event: RecorderEvent, sessionId?: string, detail?: string): Promise<void> {
    const next = deps.transition(snapshot.state, event);
    snapshot = makeSnapshot(next, sessionId ?? snapshot.sessionId, detail);
    await deps.saveSnapshot(snapshot);
  }

  async function startSession(payload: unknown): Promise<unknown> {
    const r = StartSessionSchema.safeParse(payload);
    if (!r.success) return undefined; // 上层已 warn
    // 防重复启动（真机 bug：「Cannot capture a tab with an active stream」）：
    // 已有活动会话时不新建、不发第二次启动，返回当前会话让 UI 接续显示。
    if (ACTIVE_STATES.has(snapshot.state) && snapshot.sessionId) {
      return {
        state: snapshot.state,
        sessionId: snapshot.sessionId,
        detail: '已有会话在录制中（already recording）',
      };
    }
    let session: { id: string };
    try {
      const { tabId, ...pageContext } = await deps.buildPageContext(r.data.targetTabId);
      session = await deps.createSession({
        mode: r.data.mode,
        outputTemplateId: r.data.outputTemplateId,
        userGoalPrompt: r.data.userGoalPrompt,
        pageContext,
        targetTabId: tabId,
      });
    } catch (err) {
      console.error(`[wl:router] 创建会话失败：${err instanceof Error ? err.message : String(err)}`);
      return undefined; // 未进入状态机，无需迁移
    }
    await apply('START_REQUESTED', session.id);
    // 准备阶段的任一步骤失败都必须推进到 failed（真机 e2e：tabCapture 被拒时曾卡死在 preparing）。
    try {
      if (!r.data.silent && !micGrantedFlag) {
        await deps.micBootstrap();
        micGrantedFlag = true;
      }
      if (
        r.data.mode === 'tab' &&
        (r.data.countdownSeconds ?? 0) > 0 &&
        r.data.targetTabId !== undefined &&
        deps.runTabCountdown
      ) {
        const decision = await deps.runTabCountdown(session.id, r.data.targetTabId, r.data.countdownSeconds!);
        if (snapshot.sessionId !== session.id || snapshot.state !== 'preparing') return;
        if (decision === 'cancel') {
          await apply('CANCEL_REQUESTED', session.id, '已取消录制');
          await deps.cancelSession(session.id);
          await deps.clearCapturePicker?.(session.id);
          return;
        }
      }
      // 上次失败/取消可能残留 offscreen 文档（持有旧流）→ 先关再建，否则 Chrome 报
      // 「Cannot capture a tab with an active stream」。已处于干净态时 closeIfOpen 是 no-op。
      await deps.closeOffscreen().catch(() => undefined);
      const silentOpt = r.data.silent ? { micMutedOrDisabled: true } : {};
      if (r.data.mode === 'screen' && deps.startVisibleDisplayCapture) {
        await deps.startVisibleDisplayCapture({ sessionId: session.id, micDeviceId: r.data.micDeviceId, ...silentOpt });
        return;
      }
      await deps.ensureOffscreen(r.data.mode === 'tab' ? 'USER_MEDIA' : 'DISPLAY_MEDIA');
      if (r.data.mode === 'tab') {
        // streamId 必须由 popup 在按钮点击手势内取得并传入：activeTab 只认「用户点击
        // 图标打开的 popup 内的手势」，SW 经消息转发调用已脱离手势，Chrome 报
        // 「Extension has not been invoked for the current page」（真机 bug）。
        if (!r.data.streamId) {
          throw new Error(
            '[wl:start] 模式 A 缺少 streamId：必须由 popup 在用户手势内调用 tabCapture.getMediaStreamId 后传入',
          );
        }
        await deps.sendToOffscreen('start-tab-capture', {
          sessionId: session.id,
          streamId: r.data.streamId,
          micDeviceId: r.data.micDeviceId,
          ...silentOpt,
        });
      } else {
        await deps.sendToOffscreen('start-display-capture', {
          sessionId: session.id,
          micDeviceId: r.data.micDeviceId,
          ...silentOpt,
        });
      }
      // 状态机在收到 recording-started 引擎事件后迁移到 RECORDING。
    } catch (err) {
      if (snapshot.sessionId !== session.id || snapshot.state !== 'preparing' ||
          capturePickerRequestedFor === session.id) return;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[wl:router] 会话准备失败（${session.id}）：${message}`);
      await apply('PREPARE_FAILED', session.id, message);
      await deps.cancelSession(session.id);
      await deps.clearCapturePicker?.(session.id);
      // 已创建的 offscreen 不残留（下次启动会重建）。
      await deps.closeOffscreen().catch(() => undefined);
    }
  }

  async function stop(payload: { sessionId: string; reason: 'finish' | 'cancel' }, reason: 'finish' | 'cancel'): Promise<void> {
    const sessionId = payload.sessionId ?? snapshot.sessionId;
    if (!sessionId || snapshot.sessionId !== sessionId) return;
    if (reason === 'finish') {
      if (!canFinish()) return;
      await apply('FINISH_REQUESTED', sessionId);
      await deps.sendToOffscreen('stop-session', { sessionId, reason: 'finish' });
    } else {
      if (snapshot.state !== 'preparing' && !canFinish()) return;
      await apply('CANCEL_REQUESTED', sessionId);
      // I-2：await 引擎完成清理（offscreen 的 stop-session handler 在
      // engine.cancel() 完成后才 resolve），再关文档——消灭消息竞态窗口。
      await deps.sendToOffscreen('stop-session', { sessionId, reason: 'cancel' }).catch(() => undefined);
      await deps.cancelSession(sessionId);
      await deps.clearCapturePicker?.(sessionId);
      await deps.closeOffscreen();
    }
  }

  function canFinish(): boolean {
    return snapshot.state === 'recording' || snapshot.state === 'paused';
  }

  async function finalize(sessionId: string, durationMs: number, pauses?: RecordingPause[]): Promise<void> {
    if (snapshot.sessionId !== sessionId || finalizingSessionId === sessionId) return;
    if (canFinish()) await apply('FINISH_REQUESTED', sessionId);
    if (snapshot.state !== 'processing' || finalizingSessionId === sessionId) return;
    finalizingSessionId = sessionId;
    try {
      await deps.finalizeSession(sessionId, durationMs, pauses);
      await apply('FINISH_DONE', sessionId);
      await deps.clearCapturePicker?.(sessionId);
      await deps.sendToPanel('session-ready', { sessionId, durationMs });
    } finally {
      finalizingSessionId = undefined;
    }
  }

  async function handleEngineError(env: Envelope): Promise<void> {
    const { sessionId, code, message } = EngineErrorEventSchema.parse(env.payload);
    if (snapshot.sessionId !== sessionId || !ACTIVE_STATES.has(snapshot.state)) return;
    if (code === CAPTURE_PICKER_UNAVAILABLE && snapshot.state === 'preparing' &&
        deps.openCapturePicker && capturePickerRequestedFor !== sessionId) {
      capturePickerRequestedFor = sessionId;
      try {
        await deps.closeOffscreen();
        await deps.openCapturePicker(sessionId);
        return;
      } catch (error) {
        if (snapshot.sessionId !== sessionId || snapshot.state !== 'preparing') return;
        await apply('PREPARE_FAILED', sessionId, error instanceof Error ? error.message : message);
        await deps.cancelSession(sessionId);
        await deps.clearCapturePicker?.(sessionId);
        return;
      }
    }
    if (code === CAPTURE_PICKER_CANCELLED && snapshot.state === 'preparing') {
      await apply('CANCEL_REQUESTED', sessionId, '已取消窗口选择');
      await deps.cancelSession(sessionId);
      await deps.clearCapturePicker?.(sessionId);
      await deps.closeOffscreen();
      return;
    }
    if (snapshot.state !== 'paused') {
      const preparing = snapshot.state === 'preparing';
      await apply('FAIL', sessionId, message);
      if (preparing) {
        await deps.cancelSession(sessionId);
        await deps.clearCapturePicker?.(sessionId);
      }
    }
  }

  async function handleEngineEvent(env: Envelope): Promise<void> {
    // C-3：引擎事件 payload 二次校验（ENGINE_EVENT_SCHEMAS 按 type 匹配）。
    const schema = ENGINE_EVENT_SCHEMAS[env.type];
    if (schema) {
      const r = schema.safeParse(env.payload);
      if (!r.success) {
        console.warn(`[wl:router] 丢弃 payload 不合法的引擎事件 ${env.type}：${r.error.message}`);
        return;
      }
    }
    const sessionId = (env.payload as { sessionId?: string }).sessionId;
    switch (env.type) {
      case 'recording-started': {
        const started = RecordingStartedEventSchema.parse(env.payload);
        if (snapshot.state !== 'preparing' || snapshot.sessionId !== started.sessionId) break;
        const preparing = snapshot;
        await deps.setRecordingStart?.(started.sessionId, started.startedAt ?? env.ts);
        if (snapshot === preparing) await apply('PREPARE_DONE', started.sessionId);
        break;
      }
      case 'recording-paused':
        // 引擎确认已暂停 → 状态机 PAUSE → 快照 paused（popup 据此显示）
        if (sessionId && snapshot.sessionId === sessionId && snapshot.state === 'recording') await apply('PAUSE', sessionId);
        break;
      case 'recording-resumed':
        if (sessionId && snapshot.sessionId === sessionId && snapshot.state === 'paused') await apply('RESUME', sessionId);
        break;
      case 'recording-finished': {
        const p = RecordingFinishedEventSchema.parse(env.payload);
        await finalize(p.sessionId, p.durationMs, p.pauses);
        break;
      }
      case 'recording-cancelled':
        // 引擎侧清理完成（CANCEL_REQUESTED 已迁移过状态，此处幂等收尾）。
        break;
      case 'engine-error':
        await handleEngineError(env);
        break;
      default:
        break; // audio-level / chunk-saved：高频流，不经状态机
    }
  }

  return {
    async handle(raw) {
      let env: Envelope;
      try {
        env = parseEnvelope(raw);
      } catch (err) {
        console.warn(`[wl:router] 丢弃未校验消息：${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      }
      switch (env.type) {
        case 'start-session':
          // 正常启动返回 undefined（与之前一致）；已有活动会话时返回当前状态供 UI 接续。
          return (await startSession(env.payload)) ?? undefined;
        case 'pause':
        case 'resume': {
          // C-3：命令 payload 同样过 schema。
          const r = EngineControlSchema.safeParse(env.payload);
          if (!r.success) {
            console.warn(`[wl:router] 丢弃 payload 不合法的命令 ${env.type}`);
            return undefined;
          }
          await deps.sendToOffscreen(env.type, { sessionId: r.data.sessionId });
          // 状态迁移由引擎确认事件驱动（paused/resumed），此处透传命令。
          return undefined;
        }
        case 'set-mic-muted': {
          const r = SetMicMutedSchema.safeParse(env.payload);
          if (!r.success) {
            console.warn('[wl:router] 丢弃 payload 不合法的命令 set-mic-muted');
            return undefined;
          }
          await deps.sendToOffscreen('set-mic-muted', r.data);
          return undefined;
        }
        case 'finish':
        case 'cancel': {
          const r = StopSessionSchema.safeParse(env.payload);
          if (!r.success) {
            console.warn(`[wl:router] 丢弃 payload 不合法的命令 ${env.type}`);
            return undefined;
          }
          await stop(r.data, env.type === 'finish' ? 'finish' : 'cancel');
          return undefined;
        }
        case 'mic-permission-result': {
          const r = MicPermissionResultSchema.safeParse(env.payload);
          if (r.success && r.data.granted) micGrantedFlag = true;
          return undefined;
        }
        case 'get-status': {
          const current = snapshot;
          const engine = canFinish() ? await deps.getEngineStatus() : null;
          const durationMs = engine?.sessionId === current.sessionId ? engine?.durationMs : undefined;
          return { state: current.state, sessionId: current.sessionId, detail: current.detail, durationMs };
        }
        default:
          console.warn(`[wl:router] 未知命令：${env.channel}/${env.type}`);
          return undefined;
      }
    },

    async handleEngineEvent(raw) {
      let env: Envelope;
      try {
        env = parseEnvelope(raw);
      } catch (err) {
        console.warn(`[wl:router] 丢弃未校验引擎事件：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      await handleEngineEvent(env);
    },

    async recover() {
      const stored = await deps.loadSnapshot();
      const engineStatus = await deps.getEngineStatus(); // C-1：真实查询（异步）
      const chunkCount = stored?.sessionId && stored.state === 'preparing'
        ? await deps.countSessionChunks?.(stored.sessionId) ?? 0
        : 0;
      const { next, action } = reconcileOnStartup(stored, engineStatus !== null, engineStatus, chunkCount);
      snapshot = next;
      await deps.saveSnapshot(snapshot);
      if (action === 'cancel' && next.sessionId) {
        await deps.cancelSession(next.sessionId);
        await deps.clearCapturePicker?.(next.sessionId);
      } else if (action === 'salvage' && next.sessionId) {
        // M-3：durationMs 由最后分片时间戳估计（deps 注入，测试可控）。
        const durationMs = await deps.estimateSalvageDurationMs(next.sessionId);
        await deps.finalizeSession(next.sessionId, durationMs);
        await deps.clearCapturePicker?.(next.sessionId);
        await deps.sendToPanel('session-salvaged', { sessionId: next.sessionId });
      }
    },

    async capturePickerClosed(sessionId) {
      if (snapshot.sessionId !== sessionId || !ACTIVE_STATES.has(snapshot.state)) return;
      if (snapshot.state === 'preparing') {
        await apply('CANCEL_REQUESTED', sessionId, '选窗页已关闭');
        await deps.cancelSession(sessionId);
        return;
      }
      await finalize(sessionId, await deps.estimateSalvageDurationMs(sessionId));
    },
  };
}
