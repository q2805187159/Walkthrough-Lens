import { browser } from 'wxt/browser';
import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, CircleDot, Mic, MicOff, PanelRight, Settings as SettingsIcon } from 'lucide-react';
import { AudioLevelEventSchema, makeEnvelope, parseEnvelope } from '../../src/shared/protocol';
import { subscribeExtensionTheme } from '../../src/shared/themeSync';
import { createWorkbenchHandoff } from '../../src/shared/workbenchHandoff';
import { humanizeError } from '../../src/shared/humanizeToolUi';
import { getSettings } from '../../src/storage/settings';
import { DEFAULT_OUTPUT_TEMPLATE_ID, listOutputTemplates } from '../../src/ai/outputTemplates';
import { createStorage, listSessions, openWalkthroughDB } from '../../src/storage/db';
import type { WalkthroughSession } from '../../src/types/schema';
import { recordingStartPayload } from '../../src/probe/recordingCountdown';
import { formatElapsedMs } from '../../src/probe/capsule-ui';
import { RecordingSetup, type RecentSessionSummary } from './RecordingSetup';
import { useMicrophoneLevel } from './useMicrophoneLevel';
import { canUsePageCapture, PAGE_CAPTURE_UNAVAILABLE } from '../../src/background/pageContext';
import {
  classifyRecordingFailure,
  controlsForState,
  isValidStatus,
  mergePolledStatus,
  type CaptureMode,
  type Status,
} from '../../src/background/statusPoll';

const STATE_LABEL: Record<string, string> = {
  idle: '空闲',
  preparing: '准备中（授权/创建引擎）…',
  recording: '● 录制中',
  paused: '⏸ 已暂停',
  processing: '收尾中…',
  ready: '已完成',
  failed: '✕ 失败',
  cancelled: '已取消',
};

const PROTECTED_PAGE_NOTICE = '当前系统页不支持标签页录制，已自动切换为「桌面或全屏」';

export function PopupApp() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>({ state: 'idle' });
  const [popupWindowId, setPopupWindowId] = useState<number>();
  const [pageNotice, setPageNotice] = useState('');
  const [markFeedback, setMarkFeedback] = useState('');
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [micDeviceId, setMicDeviceId] = useState('');
  const [templateId, setTemplateId] = useState(DEFAULT_OUTPUT_TEMPLATE_ID);
  const [goal, setGoal] = useState('');
  const [countdownEnabled, setCountdownEnabled] = useState(true);
  const [silentRecording, setSilentRecording] = useState(false);
  const [measure, setMeasure] = useState(false);
  const [micGranted, setMicGranted] = useState(false);
  const [hasConfiguredModel, setHasConfiguredModel] = useState(true);
  const [finishOpensPanel, setFinishOpensPanel] = useState(true);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [dark, setDark] = useState(false);
  const [protectedPage, setProtectedPage] = useState(false);
  const [templates, setTemplates] = useState<{ id: string; name: string }[]>([]);
  const [recentSessions, setRecentSessions] = useState<WalkthroughSession[]>([]);
  const [recordingLevel, setRecordingLevel] = useState(0);
  const keepRecordingRef = useRef<HTMLButtonElement>(null);

  const micLevel = useMicrophoneLevel(
    measure && micGranted && !busy && status.state !== 'recording' && status.state !== 'paused',
    micDeviceId,
  );

  async function send(type: string, payload: unknown = {}): Promise<unknown> {
    return browser.runtime.sendMessage(makeEnvelope('wl/panel', type, payload));
  }

  useEffect(() => subscribeExtensionTheme((resolved) => setDark(resolved === 'dark')), []);

  useEffect(() => {
    void browser.windows.getCurrent().then((window) => {
      if (window.id !== undefined) setPopupWindowId(window.id);
    });
    let cancelled = false;
    async function poll() {
      try {
        const s: unknown = await send('get-status');
        if (!cancelled && isValidStatus(s)) setStatus((prev) => mergePolledStatus(prev, s));
      } catch {
        // SW waking up: retry on next tick
      }
    }
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    void openWalkthroughDB().then(async (db) => {
      try {
        const sessions = await listSessions(createStorage(db));
        if (!disposed) {
          setRecentSessions(sessions.filter((session) => session.status === 'ready').slice(0, 2));
        }
      } finally {
        db.close();
      }
    }).catch(() => undefined);

    void send('list-model-profiles').then((raw) => {
      if (disposed || !Array.isArray(raw)) return;
      const configured = raw.some((item) => {
        if (!item || typeof item !== 'object') return false;
        return (item as { builtIn?: boolean }).builtIn !== true;
      });
      setHasConfiguredModel(configured);
    }).catch(() => undefined);

    const load = async () => {
      const [settings, available] = await Promise.all([getSettings(), listOutputTemplates()]);
      if (disposed) return;
      setMicDeviceId(settings.preferredMicDeviceId ?? '');
      setTemplateId(settings.defaultOutputTemplateId);
      setCountdownEnabled(settings.countdownEnabled);
      setFinishOpensPanel(settings.autoOpenSidePanelOnFinish);
      setTemplates(available.map(({ id, name }) => ({ id, name })));
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (!disposed) setMicDevices(devices.filter((device) => device.kind === 'audioinput'));
    };
    void load().catch(() => undefined);

    void browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (!disposed) setProtectedPage(!canUsePageCapture(tab?.url));
    });
    void navigator.permissions.query({ name: 'microphone' as PermissionName }).then((permission) => {
      if (!disposed) setMicGranted(permission.state === 'granted');
    }).catch(() => undefined);

    const onDevices = () => void navigator.mediaDevices.enumerateDevices().then((devices) => {
      if (!disposed) setMicDevices(devices.filter((device) => device.kind === 'audioinput'));
    });
    navigator.mediaDevices.addEventListener('devicechange', onDevices);
    return () => {
      disposed = true;
      navigator.mediaDevices.removeEventListener('devicechange', onDevices);
    };
  }, []);

  useEffect(() => {
    const listener = (raw: unknown, sender: chrome.runtime.MessageSender) => {
      if (sender.id !== chrome.runtime.id || !(sender.url === chrome.runtime.getURL('offscreen.html') ||
        sender.url?.startsWith(chrome.runtime.getURL('capture-picker.html') + '?'))) return undefined;
      try {
        const message = parseEnvelope(raw);
        if (message.channel !== 'wl/media' || message.type !== 'audio-level') return undefined;
        const level = AudioLevelEventSchema.safeParse(message.payload);
        if (level.success && level.data.sessionId === status.sessionId) setRecordingLevel(level.data.level);
      } catch { /* Ignore messages from other extension contexts. */ }
      return undefined;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [status.sessionId]);

  useEffect(() => {
    if (!confirmCancel) return;
    keepRecordingRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setConfirmCancel(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmCancel]);

  async function start(mode: CaptureMode) {
    setBusy(true);
    setPageNotice('');
    try {
      let streamId: string | undefined;
      let targetTabId: number | undefined;
      if (mode === 'tab') {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        if (tab?.id === undefined || !canUsePageCapture(tab.url)) {
          setPageNotice(PAGE_CAPTURE_UNAVAILABLE);
          return;
        }
        targetTabId = tab.id;
        // 必须在用户点击手势内同步获取 streamId，再交给 SW/目标页执行 3-2-1 倒计时，防止 Popup 失焦关闭中止录制
        streamId = await browser.tabCapture.getMediaStreamId({ targetTabId });
      }
      void send('start-session', recordingStartPayload({
        mode,
        outputTemplateId: templateId,
        userGoalPrompt: goal,
        micDeviceId,
        ...(streamId ? { streamId } : {}),
        ...(targetTabId !== undefined ? { targetTabId } : {}),
        ...(mode === 'tab' ? { countdownSeconds: countdownEnabled ? 3 : 0 } : { countdownSeconds: 0 }),
        ...(silentRecording ? { silent: true } : {}),
      })).catch(() => undefined);
      setStatus({ state: 'preparing', mode });
    } catch (err) {
      setPageNotice(humanizeError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  async function handleQuickMark() {
    if (!status.sessionId) return;
    try {
      const res = await send('manual-mark', { sessionId: status.sessionId }) as { ok?: boolean; text?: string } | undefined;
      if (res?.ok) {
        setMarkFeedback(res.text ?? '已打点');
        window.setTimeout(() => setMarkFeedback(''), 1800);
      }
    } catch {
      // Ignore transient errors
    }
  }

  function handleToggleMute() {
    if (!status.sessionId) return;
    const nextMuted = !status.micMuted;
    setStatus((prev) => ({ ...prev, micMuted: nextMuted }));
    void send('set-mic-muted', { sessionId: status.sessionId, muted: nextMuted });
  }

  function openRecent(session: RecentSessionSummary) {
    const windowId = popupWindowId ?? browser.windows.WINDOW_ID_CURRENT;
    void browser.storage.session.set({
      [`wl:open-recent:${windowId}`]: createWorkbenchHandoff(session.id, windowId),
    }).catch(() => setPageNotice('无法打开最近会话'));
    void browser.sidePanel.open({ windowId })
      .catch(() => setPageNotice('请从浏览器侧栏打开工作台'));
  }

  function finishRecording() {
    if (!status.sessionId) return;
    const windowId = popupWindowId ?? browser.windows.WINDOW_ID_CURRENT;
    if (finishOpensPanel) {
      void browser.sidePanel.open({ windowId })
        .catch(() => setPageNotice('侧栏无法自动打开，请点击侧栏按钮查看本次会话'));
    }
    void send('finish', { sessionId: status.sessionId, reason: 'finish', windowId });
  }

  const state = status.state ?? 'idle';
  const controls = controlsForState(state);
  const inFlight = state === 'preparing' || state === 'recording' || state === 'paused' || state === 'processing';
  const sid = status.sessionId;
  const failureCategory = state === 'failed' ? classifyRecordingFailure(status.detail) : 'other';

  return (
    <div className="wl-popup" data-theme={dark ? 'dark' : 'light'}>
      <header className="wl-popup-header">
        <CircleDot size={18} aria-hidden="true" />
        <h1>Walkthrough Lens</h1>
        <button
          type="button"
          title="打开工作台"
          aria-label="打开 Side Panel"
          onClick={() => void browser.sidePanel
            .open({ windowId: popupWindowId ?? browser.windows.WINDOW_ID_CURRENT })
            .catch(() => setPageNotice('请从浏览器侧栏打开工作台'))}
        >
          <PanelRight size={17} />
        </button>
        <button
          type="button"
          title="打开设置"
          aria-label="打开设置"
          onClick={() => void browser.runtime.openOptionsPage()}
        >
          <SettingsIcon size={17} />
        </button>
      </header>

      <p className="wl-popup-status" role="status" data-state={state}>
        状态：{STATE_LABEL[state] ?? state}
      </p>

      {!hasConfiguredModel && !inFlight && (
        <div className="wl-model-banner" role="status">
          <span>尚未配置 AI 模型，录屏后无法自动生成报告</span>
          <button type="button" onClick={() => void browser.runtime.openOptionsPage()}>
            去配置
          </button>
        </div>
      )}

      {(state === 'recording' || state === 'paused') && (
        <div className="wl-active-session" data-state={state}>
          <div className="wl-active-session-meta">
            <time className="wl-popup-clock" aria-label="当前录制时长">
              {formatElapsedMs(status.durationMs ?? 0)}
            </time>
            {status.mode && (
              <span>{status.mode === 'tab' ? '当前标签页' : '桌面或全屏'}</span>
            )}
          </div>
          {state === 'recording' && (
            <div className="wl-recording-level" aria-label="录制音量">
              {Array.from({ length: 5 }, (_, index) => (
                <i
                  key={index}
                  data-active={!status.micMuted && recordingLevel >= (index + 1) * 0.16}
                  style={{ height: `${6 + index * 3}px` }}
                />
              ))}
            </div>
          )}
          <div className="wl-quick-icons">
            <button
              type="button"
              className="wl-quick-icon-btn"
              aria-pressed={Boolean(status.micMuted)}
              aria-label={status.micMuted ? '取消静音' : '静音麦克风'}
              title={status.micMuted ? '取消静音' : '静音麦克风'}
              onClick={handleToggleMute}
            >
              {status.micMuted ? <MicOff size={15} /> : <Mic size={15} />}
            </button>
            <button
              type="button"
              className="wl-quick-icon-btn"
              aria-label="打标记"
              title="手动打点"
              onClick={() => void handleQuickMark()}
            >
              <BookmarkPlus size={15} />
            </button>
          </div>
        </div>
      )}

      {markFeedback && (
        <p className="wl-popup-notice" role="status">{markFeedback}</p>
      )}

      {status.micDeviceFallback && (
        <p className="wl-popup-notice" role="status">所选麦克风不可用，已使用系统默认设备。</p>
      )}

      {state === 'failed' && status.detail && (
        <div className="wl-popup-error" role="alert">
          <p>原因：{humanizeError(status.detail)}</p>
          {failureCategory === 'mic' && (
            <button
              type="button"
              onClick={() => void browser.tabs.create({ url: chrome.runtime.getURL('permissions.html') })}
            >
              重新授权麦克风
            </button>
          )}
          {failureCategory === 'tab' && (
            <button type="button" onClick={() => void start('screen')}>
              改用桌面录制
            </button>
          )}
        </div>
      )}

      {(pageNotice || (protectedPage && !inFlight)) && (
        <p className="wl-popup-notice" role="status">
          {pageNotice || PROTECTED_PAGE_NOTICE}
        </p>
      )}

      {state === 'ready' && (
        <div className="wl-ready">
          <span>✓ 录制已完成</span>
          <button
            type="button"
            className="btn btn-primary btn-sm btn-block"
            onClick={() => void browser.sidePanel
              .open({ windowId: popupWindowId ?? browser.windows.WINDOW_ID_CURRENT })
              .catch(() => setPageNotice('请从浏览器侧栏打开工作台'))}
          >
            在工作台中整理
          </button>
        </div>
      )}

      {!inFlight ? (
        <RecordingSetup
          micDeviceId={micDeviceId}
          micDevices={micDevices}
          micGranted={micGranted}
          micLevel={micLevel}
          measure={measure}
          silentRecording={silentRecording}
          setSilentRecording={setSilentRecording}
          setMicDeviceId={setMicDeviceId}
          setMeasure={setMeasure}
          templateId={templateId}
          templates={templates}
          setTemplateId={setTemplateId}
          goal={goal}
          setGoal={setGoal}
          countdownEnabled={countdownEnabled}
          setCountdownEnabled={setCountdownEnabled}
          busy={busy}
          protectedPage={protectedPage}
          start={start}
          finishOpensPanel={finishOpensPanel}
          setFinishOpensPanel={setFinishOpensPanel}
          recentSessions={recentSessions}
          openRecent={openRecent}
        />
      ) : state === 'processing' ? (
        <div className="wl-processing-card" role="status">
          <p>正在保存录屏分片与关键素材…</p>
          <div className="wl-processing-bar" aria-hidden="true" />
        </div>
      ) : state === 'preparing' ? (
        <div className="wl-processing-card" role="status">
          <p>正在准备录制环境…</p>
          <small>如已打开选窗页或麦克风授权页，请在对应标签页完成确认。</small>
          <div className="wl-processing-bar" aria-hidden="true" />
          {sid && controls.includes('cancel') && (
            <button
              type="button"
              className="wl-control-button wl-control-cancel"
              onClick={() => setConfirmCancel(true)}
            >
              取消录制
            </button>
          )}
        </div>
      ) : (
        <div className="wl-controls-stack">
          {controls.includes('finish') && (
            <button
              type="button"
              aria-label="完成"
              className="wl-control-button wl-control-finish"
              onClick={finishRecording}
            >
              完成并整理
            </button>
          )}
          <div className="wl-controls-row">
            {controls.includes('pause') && (
              <button
                type="button"
                className="wl-control-button wl-control-pause"
                onClick={() => void send('pause', { sessionId: sid })}
              >
                暂停
              </button>
            )}
            {controls.includes('resume') && (
              <button
                type="button"
                className="wl-control-button wl-control-resume"
                onClick={() => void send('resume', { sessionId: sid })}
              >
                继续
              </button>
            )}
            {controls.includes('cancel') && (
              <button
                type="button"
                className="wl-control-button wl-control-cancel"
                onClick={() => setConfirmCancel(true)}
              >
                取消录制
              </button>
            )}
          </div>
        </div>
      )}

      {confirmCancel && inFlight && sid && (
        <section className="wl-cancel-confirm" aria-label="取消录制确认">
          <p>放弃本次录制？该片段将被删除。</p>
          <div className="wl-cancel-actions">
            <button
              ref={keepRecordingRef}
              type="button"
              onClick={() => setConfirmCancel(false)}
            >
              继续录制
            </button>
            <button
              type="button"
              className="wl-confirm-discard"
              onClick={() => {
                setConfirmCancel(false);
                void send('cancel', { sessionId: sid, reason: 'cancel' });
              }}
            >
              放弃录制
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
