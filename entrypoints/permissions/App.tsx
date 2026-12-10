import { browser } from 'wxt/browser';
import { useEffect, useRef, useState } from 'react';
import { makeEnvelope } from '../../src/shared/protocol';
import { subscribeExtensionTheme } from '../../src/shared/themeSync';
import { grantMicrophone, isMicPermissionGranted, shouldLockMicReport } from '../../src/background/micGrant';

/**
 * 可见权限引导页（用户 Stage 2 指令 §3）：麦克风授权在可见上下文完成。
 *
 * 授权模型：麦克风是 origin 级 Web 内容权限（chrome-extension://<id>），不是 chrome.permissions。
 * 仅在 granted === true 时锁定 reported.current；拒绝或失败后允许无限次重试并正常回调 SW。
 */
export function PermissionsApp() {
  const reported = useRef(false);
  const [status, setStatus] = useState<'idle' | 'working' | 'granted' | 'denied'>('idle');
  const [error, setError] = useState<string | undefined>(undefined);
  const [hint, setHint] = useState('');

  useEffect(() => subscribeExtensionTheme(), []);

  function report(granted: boolean, err?: string) {
    if (reported.current) return;
    if (shouldLockMicReport(granted)) {
      reported.current = true;
    }
    void browser.runtime.sendMessage(
      makeEnvelope('wl/panel', 'mic-permission-result', { granted, error: err }),
    );
  }

  async function grant() {
    setStatus('working');
    setError(undefined);
    // 按钮点击 = 用户手势：getUserMedia 的权限 prompt 仅在手势内可弹。
    const result = await grantMicrophone(() =>
      navigator.mediaDevices.getUserMedia({ audio: true }),
    );
    if (result.granted) {
      setStatus('granted');
      report(true);
    } else {
      setStatus('denied');
      setError(result.error);
      report(false, result.error);
    }
  }

  async function checkHint() {
    // 仅 UI 提示（不作为授权依据）。
    const granted = await isMicPermissionGranted((d) => navigator.permissions.query(d as PermissionDescriptor));
    setHint(granted ? '浏览器显示本扩展已有麦克风权限，可直接关闭本页。' : '当前尚未检测到已授权状态，请点击上方按钮完成授权。');
  }

  return (
    <main className="min-h-dvh bg-[var(--surface-0)] p-6 text-sm text-[var(--text-primary)]">
      <section className="card mx-auto max-w-xl p-5">
        <h1 className="text-base font-semibold text-[var(--text-primary)]">麦克风权限引导</h1>
        <p className="mt-2 text-[var(--text-secondary)]">
          录屏走查需要麦克风录制你的讲解。点击下方按钮，在浏览器弹窗中选择「允许」。
        </p>

        {status === 'granted' ? (
          <p
            role="status"
            className="mt-4 rounded-md bg-[var(--success-bg)] px-3 py-2 text-[var(--success-text)]"
          >
            ✅ 麦克风已授权，可以关闭本页返回录屏。
          </p>
        ) : (
          <button
            type="button"
            disabled={status === 'working'}
            className="btn btn-primary mt-4 min-h-9 px-4"
            onClick={() => void grant()}
          >
            {status === 'working' ? '等待授权…' : status === 'denied' ? '重试授予麦克风' : '授予麦克风'}
          </button>
        )}

        {status === 'denied' && (
          <div
            role="alert"
            className="mt-4 rounded-md bg-[var(--danger-bg)] px-3 py-2 text-[var(--danger-text)]"
          >
            <p>授权未完成：{error}</p>
            <p className="mt-1 text-xs">
              若弹窗被关闭或被拒：点地址栏左侧锁图标 → 麦克风 → 「允许」，然后点击上方按钮重试。
            </p>
          </div>
        )}

        <p className="mt-4 text-xs text-[var(--text-secondary)]">
          提示：若没有弹出授权窗口，请在浏览器站点设置里把本扩展的麦克风设为「允许」。
          <button
            type="button"
            className="ml-2 text-[var(--accent-text)] underline"
            onClick={() => void checkHint()}
          >
            检查权限状态
          </button>
          {hint && <span className="ml-1 text-[var(--success-text)]">{hint}</span>}
        </p>
      </section>
    </main>
  );
}
