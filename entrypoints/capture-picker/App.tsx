import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, CircleDot, Mic, MicOff, Monitor, PanelRight, Pause, Play, Square, X } from 'lucide-react';
import type { EngineState } from '../../src/media/recordingEngine';
import { formatElapsedMs } from '../../src/probe/capsule-ui';

type PickerState = EngineState | 'loading' | 'expired';
export type PickerControl = 'pause' | 'resume' | 'finish' | 'cancel';

const STATUS: Record<PickerState, string> = {
  loading: '正在准备录制',
  expired: '此录制请求已失效，请从录制器重新开始。',
  idle: '选择一个窗口或屏幕',
  preparing: '选择一个窗口或屏幕',
  recording: '● 正在录制桌面画面',
  paused: '⏸ 录制已暂停',
  ready: '✓ 录制已完成',
  cancelled: '录制已取消',
  failed: '录制未能开始',
};

export function CapturePickerApp(
  {
    state,
    detail,
    durationMs = 0,
    audioLevel = 0,
    micMuted = false,
    start,
    control,
    onToggleMute,
    onMark,
    onOpenWorkbench,
  }: {
    state: PickerState;
    detail?: string;
    durationMs?: number;
    audioLevel?: number;
    micMuted?: boolean;
    start?: () => Promise<unknown> | undefined;
    control?: (action: PickerControl) => Promise<unknown>;
    onToggleMute?: () => void;
    onMark?: () => Promise<string | undefined>;
    onOpenWorkbench?: () => void;
  },
) {
  const [selecting, setSelecting] = useState(false);
  const [controlError, setControlError] = useState('');
  const [markToast, setMarkToast] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const keepBtnRef = useRef<HTMLButtonElement>(null);

  const active = state === 'recording' || state === 'paused';
  const canStart = state === 'preparing' && !!start;

  useEffect(() => {
    if (!confirmCancel) return;
    keepBtnRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setConfirmCancel(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmCancel]);

  function chooseWindow() {
    setSelecting(true);
    setControlError('');
    void start?.()?.catch(() => {
      setSelecting(false);
      setControlError('无法开启窗口选择器，请重新开始。');
    });
  }

  function run(action: PickerControl) {
    setControlError('');
    void control?.(action).catch(() => setControlError('录制控制暂未响应，请重试。'));
  }

  async function handleMark() {
    if (!onMark) return;
    setControlError('');
    try {
      const text = await onMark();
      if (text) {
        setMarkToast(text);
        window.setTimeout(() => setMarkToast(''), 1800);
      }
    } catch {
      setControlError('打点暂未保存，请重试。');
    }
  }

  const levelPercent = Math.round(Math.max(0, Math.min(1, audioLevel)) * 100);

  return (
    <main
      className="grid min-h-dvh place-items-center px-4 py-10"
      style={{ background: 'var(--surface-0)', color: 'var(--text-primary)' }}
    >
      <section
        className="w-full max-w-lg rounded-2xl p-6 sm:p-8"
        style={{
          background: 'var(--surface-1)',
          border: '1px solid var(--border-strong)',
          boxShadow: 'var(--shadow-md)',
        }}
        aria-labelledby="capture-title"
      >
        <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--brand)' }}>
          <CircleDot size={18} aria-hidden="true" />
          <span>Walkthrough Lens</span>
        </div>

        <h1
          id="capture-title"
          className="mt-2 flex items-center gap-2 text-xl font-semibold tracking-tight"
          style={{ color: 'var(--text-primary)' }}
        >
          <Monitor size={20} aria-hidden="true" style={{ color: 'var(--brand)' }} />
          录制桌面窗口
        </h1>

        <p role="status" className="mt-3 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
          {selecting && canStart ? '请在浏览器选择器中选择共享来源' : STATUS[state]}
        </p>

        {(canStart || active) && (
          <p className="mt-1.5 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
            录制内容仅保存在本机。请保持此页打开，录制期间可自由切换至目标软件。
          </p>
        )}

        {active && (
          <div
            className="mt-4 flex items-center justify-between gap-3 rounded-xl px-4 py-3"
            style={{
              background: state === 'paused' ? 'var(--warning-bg)' : 'var(--danger-bg)',
              border: `1px solid ${state === 'paused' ? 'var(--warning)' : 'var(--danger)'}`,
              color: state === 'paused' ? 'var(--warning-text)' : 'var(--danger-text)',
            }}
          >
            <time
              className="text-xl font-bold tabular-nums"
              aria-label="当前录制时长"
            >
              {formatElapsedMs(durationMs)}
            </time>

            <div
              role="meter"
              aria-label="录制音量"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={micMuted ? 0 : levelPercent}
              className="flex h-5 items-end gap-1"
            >
              {Array.from({ length: 5 }, (_, index) => {
                const lit = state === 'recording' && !micMuted && audioLevel >= (index + 1) * 0.16;
                return (
                  <span
                    key={index}
                    className="w-1 rounded-full transition-colors"
                    style={{
                      height: `${6 + index * 3}px`,
                      background: lit ? 'var(--danger-text)' : 'var(--border-strong)',
                    }}
                  />
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              {onToggleMute && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-pressed={micMuted}
                  aria-label={micMuted ? '取消静音' : '静音麦克风'}
                  onClick={onToggleMute}
                  style={{ background: 'var(--surface-1)' }}
                >
                  {micMuted ? <MicOff size={14} /> : <Mic size={14} />}
                  {micMuted ? '已静音' : '静音'}
                </button>
              )}
              {onMark && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="手动打点"
                  onClick={() => void handleMark()}
                  style={{ background: 'var(--surface-1)' }}
                >
                  <BookmarkPlus size={14} />
                  打点
                </button>
              )}
            </div>
          </div>
        )}

        {markToast && (
          <p
            role="status"
            className="mt-3 rounded-lg px-3 py-2 text-xs font-medium"
            style={{
              background: 'var(--accent-subtle)',
              color: 'var(--accent-text)',
            }}
          >
            {markToast}
          </p>
        )}

        {(controlError || detail) && (
          <p
            aria-live="polite"
            className="mt-3 rounded-lg px-3 py-2 text-xs"
            style={{
              background: 'var(--danger-bg)',
              color: 'var(--danger-text)',
              border: '1px solid var(--danger)',
            }}
          >
            {controlError || detail}
          </p>
        )}

        {canStart && (
          <div className="mt-6 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={selecting}
              onClick={chooseWindow}
            >
              选择窗口或屏幕
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              onClick={() => run('cancel')}
            >
              取消
            </button>
          </div>
        )}

        {active && (
          <div className="mt-5 grid gap-2.5">
            <button
              type="button"
              className="btn btn-primary btn-lg btn-block"
              onClick={() => run('finish')}
            >
              <Square size={15} />
              完成并整理
            </button>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                className="btn btn-secondary btn-lg"
                onClick={() => run(state === 'paused' ? 'resume' : 'pause')}
              >
                {state === 'paused' ? <Play size={15} /> : <Pause size={15} />}
                {state === 'paused' ? '继续' : '暂停'}
              </button>
              <button
                type="button"
                className="btn btn-danger btn-lg"
                onClick={() => setConfirmCancel(true)}
              >
                <X size={15} />
                取消录制
              </button>
            </div>
          </div>
        )}

        {confirmCancel && active && (
          <div
            className="mt-4 rounded-xl p-3 text-xs"
            style={{
              background: 'var(--warning-bg)',
              border: '1px solid var(--warning)',
              color: 'var(--warning-text)',
            }}
          >
            <p className="font-medium">放弃本次录制？已录制片段将被清除。</p>
            <div className="mt-2.5 flex gap-2">
              <button
                ref={keepBtnRef}
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ background: 'var(--surface-1)' }}
                onClick={() => setConfirmCancel(false)}
              >
                继续录制
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => {
                  setConfirmCancel(false);
                  run('cancel');
                }}
              >
                确认放弃
              </button>
            </div>
          </div>
        )}

        {state === 'ready' && (
          <div
            className="mt-5 grid gap-3 rounded-xl p-4"
            style={{
              background: 'var(--success-bg)',
              border: '1px solid var(--success)',
              color: 'var(--success-text)',
            }}
          >
            <p className="text-sm font-semibold">录制已完成，素材已安全写入本地。</p>
            {onOpenWorkbench && (
              <button
                type="button"
                className="btn btn-primary btn-lg btn-block"
                onClick={onOpenWorkbench}
              >
                <PanelRight size={16} />
                打开侧边栏工作台
              </button>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
