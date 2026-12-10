import { browser } from 'wxt/browser';
import { AudioLines, Globe, Mic, Monitor } from 'lucide-react';
import { useState } from 'react';
import { resolveCaptureMode, type CaptureMode } from '../../src/background/statusPoll';
import { updateSettings } from '../../src/storage/settings';
import { formatElapsedMs } from '../../src/probe/capsule-ui';

const LAST_MODE_KEY = 'wl:lastCaptureMode';

function readStoredMode(): CaptureMode {
  try {
    const raw = window.localStorage.getItem(LAST_MODE_KEY);
    return raw === 'screen' ? 'screen' : 'tab';
  } catch {
    return 'tab';
  }
}

function writeStoredMode(mode: CaptureMode): void {
  try {
    window.localStorage.setItem(LAST_MODE_KEY, mode);
  } catch {
    // Ignore storage failures.
  }
}

export interface RecentSessionSummary {
  id: string;
  title?: string;
  durationMs?: number;
}

interface SetupProps {
  micDeviceId: string;
  micDevices: MediaDeviceInfo[];
  micGranted: boolean;
  micLevel: number;
  measure: boolean;
  silentRecording: boolean;
  setSilentRecording(value: boolean): void;
  setMicDeviceId(value: string): void;
  setMeasure(value: boolean): void;
  templateId: string;
  templates: { id: string; name: string }[];
  setTemplateId(value: string): void;
  goal: string;
  setGoal(value: string): void;
  countdownEnabled: boolean;
  setCountdownEnabled(value: boolean): void;
  busy: boolean;
  protectedPage: boolean;
  start(mode: CaptureMode): Promise<void>;
  finishOpensPanel: boolean;
  setFinishOpensPanel(value: boolean): void;
  recentSessions: RecentSessionSummary[];
  openRecent(session: RecentSessionSummary): void;
}

export function RecordingSetup({
  micDeviceId,
  micDevices,
  micGranted,
  micLevel,
  measure,
  silentRecording,
  setSilentRecording,
  setMicDeviceId,
  setMeasure,
  templateId,
  templates,
  setTemplateId,
  goal,
  setGoal,
  countdownEnabled,
  setCountdownEnabled,
  busy,
  protectedPage,
  start,
  finishOpensPanel,
  setFinishOpensPanel,
  recentSessions,
  openRecent,
}: SetupProps) {
  const [preferredMode, setPreferredMode] = useState<CaptureMode>(() => readStoredMode());
  const mode = resolveCaptureMode(preferredMode, protectedPage);

  function selectMode(choice: CaptureMode) {
    if (choice === 'tab' && protectedPage) return;
    setPreferredMode(choice);
    writeStoredMode(choice);
  }

  return (
    <>
      <div className="wl-readiness-row">
        {micGranted ? (
          <span className="wl-mic-pill">
            <span className="wl-mic-dot" aria-hidden="true" />
            麦克风已就绪
          </span>
        ) : (
          <button
            type="button"
            className="wl-mic-auth-btn"
            onClick={() => void browser.tabs.create({ url: chrome.runtime.getURL('permissions.html') })}
          >
            <Mic size={12} aria-hidden="true" />
            授权麦克风
          </button>
        )}
        <label className="wl-silent-toggle">
          <input
            type="checkbox"
            checked={silentRecording}
            onChange={(event) => setSilentRecording(event.target.checked)}
          />
          静音录屏
        </label>
      </div>

      <div className="wl-capture-modes">
        {(['tab', 'screen'] as const).map((choice) => {
          const isTab = choice === 'tab';
          return (
            <button
              type="button"
              key={choice}
              disabled={isTab && protectedPage}
              aria-pressed={mode === choice}
              aria-label={isTab ? '录制当前标签页' : '录制桌面窗口/全屏'}
              className="wl-mode-button"
              onClick={() => selectMode(choice)}
            >
              <strong>
                {isTab ? <Globe size={15} aria-hidden="true" /> : <Monitor size={15} aria-hidden="true" />}
                {isTab ? '当前标签页' : '桌面或全屏'}
              </strong>
              <span>{isTab ? '含页面与源码探针' : '支持本地软件与全屏'}</span>
            </button>
          );
        })}
      </div>

      <label className="wl-skill-row" htmlFor="wl-popup-skill">
        <span>预设 Skill</span>
        <select
          id="wl-popup-skill"
          value={templateId}
          onChange={(event) => {
            setTemplateId(event.target.value);
            void updateSettings({ defaultOutputTemplateId: event.target.value });
          }}
        >
          {templates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        aria-label="开始录制"
        className="btn btn-primary btn-block wl-start-button"
        disabled={busy}
        onClick={() => void start(mode)}
      >
        ● 开始录制
      </button>

      {countdownEnabled && mode === 'tab' && (
        <p className="wl-countdown-hint">将在 3 秒后开始</p>
      )}

      <details className="wl-advanced">
        <summary>高级选项</summary>
        <label className="mt-3 block text-xs font-medium">
          麦克风
          <select
            className="mt-1 w-full rounded border px-2 py-1.5"
            value={micDeviceId}
            onChange={(event) => {
              const next = event.target.value;
              setMicDeviceId(next);
              void updateSettings({ preferredMicDeviceId: next || undefined }).catch(() => undefined);
            }}
          >
            <option value="">系统默认</option>
            {micDeviceId && !micDevices.some(({ deviceId }) => deviceId === micDeviceId) && (
              <option value={micDeviceId}>已选麦克风（当前不可用）</option>
            )}
            {micDevices.map((device, index) => device.deviceId && (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label || `麦克风 ${index + 1}`}
              </option>
            ))}
          </select>
        </label>
        <div className="mt-2 flex h-5 items-center gap-1" aria-label="麦克风电平">
          {Array.from({ length: 12 }, (_, index) => (
            <span
              key={index}
              className="h-3 flex-1 rounded-sm"
              style={{ background: micLevel * 12 > index ? 'var(--success)' : 'var(--border)' }}
            />
          ))}
          {micGranted ? (
            <button
              type="button"
              className="wl-field-button"
              aria-pressed={measure}
              onClick={() => setMeasure(!measure)}
            >
              <AudioLines size={14} />
              {measure ? '停止测音' : '测音'}
            </button>
          ) : (
            <button
              type="button"
              className="wl-field-button"
              onClick={() => void browser.tabs.create({ url: chrome.runtime.getURL('permissions.html') })}
            >
              授权麦克风
            </button>
          )}
        </div>
        <label className="mt-3 block text-xs font-medium">
          本次走查目标
          <input
            className="mt-1 w-full rounded border px-2 py-1.5"
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="例如：检查结账流程的易用性"
          />
        </label>
        <label className="wl-countdown-toggle">
          <input
            type="checkbox"
            checked={countdownEnabled}
            onChange={(event) => {
              setCountdownEnabled(event.target.checked);
              void updateSettings({ countdownEnabled: event.target.checked });
            }}
          />
          3-2-1 倒计时
        </label>
        <label className="wl-countdown-toggle">
          <input
            type="checkbox"
            checked={finishOpensPanel}
            onChange={(event) => {
              const value = event.target.checked;
              setFinishOpensPanel(value);
              void updateSettings({ autoOpenSidePanelOnFinish: value });
            }}
          />
          完成后自动打开工作台
        </label>
      </details>

      {recentSessions.length > 0 && (
        <div className="wl-recent">
          <p>最近会话</p>
          {recentSessions.map((session) => (
            <button key={session.id} type="button" onClick={() => openRecent(session)}>
              <span className="wl-recent-title">{session.title || '未命名会话'}</span>
              <span className="wl-recent-meta">{formatElapsedMs(session.durationMs ?? 0)} →</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
