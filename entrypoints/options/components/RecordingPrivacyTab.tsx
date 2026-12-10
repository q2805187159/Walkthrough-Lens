import { useEffect, useState } from 'react';
import { makeEnvelope } from '../../../src/shared/protocol';
import { getSettings, updateSettings, type Settings } from '../../../src/storage/settings';

const input = 'input mt-1';
const action = 'btn btn-secondary btn-inline';
const bytes = (value: number) =>
  value < 1024 * 1024 ? `${Math.round(value / 1024)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`;

interface MaintenanceResult {
  ok: boolean;
  removed?: number;
  usage?: number;
  quota?: number;
  error?: string;
}

type MaintenanceAction = 'estimate' | 'purge' | 'clearSessions' | 'clear';

async function maintain(kind: MaintenanceAction): Promise<MaintenanceResult> {
  const result = (await chrome.runtime.sendMessage(
    makeEnvelope('wl/panel', 'settings-storage-maintenance', { action: kind }),
  )) as MaintenanceResult | undefined;
  if (!result?.ok) throw new Error(result?.error ?? '本地数据操作失败，请重试。');
  return result;
}

export function RecordingPrivacyTab() {
  const [settings, setSettings] = useState<Settings>();
  const [usage, setUsage] = useState<MaintenanceResult>();
  const [shortcuts, setShortcuts] = useState<chrome.commands.Command[]>([]);
  const [confirmAction, setConfirmAction] = useState<'clearSessions' | 'clear'>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    void getSettings()
      .then((value) => {
        if (active) setSettings(value);
      })
      .catch(() => {
        if (active) setStatus('无法读取录制设置');
      });
    void chrome.commands
      .getAll()
      .then((value) => {
        if (active) setShortcuts(value);
      })
      .catch(() => undefined);
    void maintain('estimate')
      .then((value) => {
        if (active) setUsage(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function save(patch: Parameters<typeof updateSettings>[0]) {
    try {
      setSettings(await updateSettings(patch));
      setStatus('设置已保存');
    } catch {
      setStatus('无法保存设置，请重试。');
    }
  }

  async function runMaintenance(kind: 'purge' | 'clearSessions' | 'clear') {
    setBusy(true);
    try {
      const result = await maintain(kind);
      if (kind === 'clear') {
        setStatus('已彻底重置扩展本地数据');
        setSettings(await getSettings());
      } else if (kind === 'clearSessions') {
        setStatus('已清理全部录屏与报告（模型 Key 与 Skill 已保留）');
      } else {
        setStatus(`已清理 ${result.removed ?? 0} 个过期会话`);
      }
      setUsage(await maintain('estimate').catch(() => undefined));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '本地数据操作失败，请重试。');
    } finally {
      setBusy(false);
      setConfirmAction(undefined);
    }
  }

  if (!settings)
    return (
      <section aria-busy={!status} className="rounded-lg border bg-white p-5">
        {status || '正在读取录制设置…'}
      </section>
    );
  const usedBytes = usage?.usage ?? 0;
  const quotaBytes = usage?.quota ?? 0;
  return (
    <section className="space-y-5 rounded-lg border bg-white p-4 sm:p-5">
      <h2 className="text-lg font-semibold">录制与隐私</h2>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
        {(
          [
            ['countdownEnabled', '录制倒计时'],
            ['liveCaptionEnabled', '实时字幕'],
            ['autoOpenSidePanelOnFinish', '完成后打开侧栏'],
            ['privacyRedactionEnabled', '发送模型前自动脱敏'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings[key]}
              onChange={(event) => void save({ [key]: event.target.checked })}
            />
            {label}
          </label>
        ))}
        <p className="text-sm text-neutral-700 sm:col-span-2">
          实时字幕需要浏览器支持本机语音识别。音频在设备上处理。
        </p>
        <details className="rounded-lg border p-3 text-xs text-neutral-600 sm:col-span-2">
          <summary className="cursor-pointer font-medium text-[var(--text-primary)]">
            查看内置隐私脱敏保护项（只读）
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-4">
            <li>鉴权凭证：Bearer Token、JWT、OpenAI / GitHub / Google / Groq 等 API Key</li>
            <li>个人敏感信息：电子邮箱、中国大陆手机号、15/18 位身份证号、银行卡号</li>
            <li>页面采集期：密码框与敏感输入框默认以 <code>[REDACTED]</code> 替代，绝不落盘明文</li>
            <li>导出二次扫描：导出报告前自动复核残留密钥、Cookie、内网 IP 与环境变量</li>
          </ul>
        </details>
        <label className="grid gap-1 text-sm">
          完成后处理策略
          <select
            className={input}
            value={settings.autoProcessOnFinish}
            onChange={(event) =>
              void save({ autoProcessOnFinish: event.target.value as Settings['autoProcessOnFinish'] })
            }
          >
            <option value="prompt_first">先让我补一句指令</option>
            <option value="auto">立即自动处理</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          外观主题
          <select
            className={input}
            value={settings.theme}
            onChange={(event) => void save({ theme: event.target.value as Settings['theme'] })}
          >
            <option value="system">跟随系统</option>
            <option value="light">浅色</option>
            <option value="dark">深色</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          保留天数
          <input
            type="number"
            min={1}
            step={1}
            className={input}
            defaultValue={settings.retentionDays}
            key={settings.retentionDays}
            onBlur={(event) => {
              const days = event.currentTarget.valueAsNumber;
              if (days === settings.retentionDays) return;
              if (!event.currentTarget.validity.valid || !Number.isFinite(days)) {
                event.currentTarget.value = String(settings.retentionDays);
                setStatus('保留天数须为正整数。');
              } else void save({ retentionDays: days });
            }}
          />
        </label>
        <label className="grid gap-1 text-sm">
          项目根路径
          <input
            className={input}
            placeholder="例如：E:\project\my-web-app"
            defaultValue={settings.localRepoRootPath ?? ''}
            key={settings.localRepoRootPath ?? ''}
            onBlur={(event) => {
              const path = event.currentTarget.value.trim() || undefined;
              if (path !== settings.localRepoRootPath) void save({ localRepoRootPath: path });
            }}
          />
          <span className="text-xs text-neutral-600">
            用于将报告中的源码定位拼接为本地 IDE（VS Code / Cursor）可点击路径。
          </span>
        </label>
      </fieldset>
      <section className="space-y-3 border-t pt-4">
        <div>
          <h3 className="font-medium">Agent 重试与上下文管理</h3>
          <p className="mt-1 text-xs text-neutral-600">
            瞬时错误（超时/429/5xx/断流）默认在当前模型内自动退避重试 5 次，绝不自动降级或切换其他模型；上下文压缩摘要默认沿用当前主模型。
          </p>
        </div>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.agentRetry.enabled}
              onChange={(event) =>
                void save({ agentRetry: { enabled: event.target.checked } })
              }
            />
            启用同模型瞬时错误自动重试
          </label>
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.contextConfig.autoCompactEnabled}
              onChange={(event) =>
                void save({ contextConfig: { autoCompactEnabled: event.target.checked } })
              }
            />
            上下文超阈值时自动压缩历史
          </label>
          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.contextConfig.pruneOldToolOutputs}
              onChange={(event) =>
                void save({ contextConfig: { pruneOldToolOutputs: event.target.checked } })
              }
            />
            自动折叠历史大段工具输出（零 Token 成本）
          </label>
          <label className="grid gap-1 text-sm">
            最大自动重试次数（0–8，默认 5）
            <input
              type="number"
              min={0}
              max={8}
              step={1}
              className={input}
              value={settings.agentRetry.maxRetries}
              onChange={(event) => {
                const n = Math.min(8, Math.max(0, Math.round(event.target.valueAsNumber || 0)));
                void save({ agentRetry: { maxRetries: n } });
              }}
            />
          </label>
          <label className="grid gap-1 text-sm">
            流式空闲卡死超时（秒，15–180）
            <input
              type="number"
              min={15}
              max={180}
              step={5}
              className={input}
              value={Math.round(settings.agentRetry.streamIdleTimeoutMs / 1000)}
              onChange={(event) => {
                const sec = Math.min(180, Math.max(15, Math.round(event.target.valueAsNumber || 60)));
                void save({ agentRetry: { streamIdleTimeoutMs: sec * 1000 } });
              }}
            />
          </label>
          <label className="grid gap-1 text-sm">
            自动压缩触发阈值（{Math.round(settings.contextConfig.autoCompactThresholdRatio * 100)}%）
            <input
              type="range"
              min={50}
              max={95}
              step={1}
              className="mt-2"
              value={Math.round(settings.contextConfig.autoCompactThresholdRatio * 100)}
              onChange={(event) =>
                void save({
                  contextConfig: { autoCompactThresholdRatio: event.target.valueAsNumber / 100 },
                })
              }
            />
          </label>
          <label className="grid gap-1 text-sm">
            压缩后保留近期 Token（2000–64000）
            <input
              type="number"
              min={2000}
              max={64000}
              step={1000}
              className={input}
              defaultValue={settings.contextConfig.keepRecentTokens}
              key={settings.contextConfig.keepRecentTokens}
              onBlur={(event) => {
                const val = Math.min(
                  64_000,
                  Math.max(2_000, Math.round(event.currentTarget.valueAsNumber || 12_000)),
                );
                if (val !== settings.contextConfig.keepRecentTokens) {
                  void save({ contextConfig: { keepRecentTokens: val } });
                }
              }}
            />
          </label>
          <label className="grid gap-1 text-sm">
            历史图片像素保留轮数（0–5）
            <input
              type="number"
              min={0}
              max={5}
              step={1}
              className={input}
              value={settings.contextConfig.keepImageTurns}
              onChange={(event) => {
                const n = Math.min(5, Math.max(0, Math.round(event.target.valueAsNumber || 0)));
                void save({ contextConfig: { keepImageTurns: n } });
              }}
            />
          </label>
          <label className="grid gap-1 text-sm">
            单轮最大 Agent 工具步数（6–40）
            <input
              type="number"
              min={6}
              max={40}
              step={1}
              className={input}
              value={settings.contextConfig.maxAgentTurns}
              onChange={(event) => {
                const n = Math.min(40, Math.max(6, Math.round(event.target.valueAsNumber || 20)));
                void save({ contextConfig: { maxAgentTurns: n } });
              }}
            />
          </label>
        </fieldset>
      </section>
      <section className="space-y-2 border-t pt-4">
        <h3 className="font-medium">快捷键</h3>
        <ul className="space-y-1 text-sm">
          {shortcuts
            .filter(({ name }) => name && !name.startsWith('_'))
            .map((command) => (
              <li key={command.name} className="flex flex-wrap justify-between gap-2">
                <span>{command.description || command.name}</span>
                <kbd className="font-mono">{command.shortcut || '未设置'}</kbd>
              </li>
            ))}
        </ul>
        <button
          type="button"
          className={action}
          onClick={() => {
            void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {
              setStatus('请在 Chrome 地址栏打开 chrome://extensions/shortcuts');
            });
          }}
        >
          管理扩展快捷键
        </button>
      </section>
      <section className="space-y-3 border-t pt-4">
        <h3 className="font-medium">本地扩展数据</h3>
        <p className="text-sm text-neutral-600">
          {quotaBytes > 0
            ? `扩展站点用量估算 ${bytes(usedBytes)} / ${bytes(quotaBytes)}`
            : '浏览器未提供存储配额。'}
        </p>
        {quotaBytes > 0 && (
          <progress
            aria-label="本地存储使用量"
            className="h-2.5 w-full"
            value={Math.min(usedBytes, quotaBytes)}
            max={quotaBytes}
          />
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className={action} onClick={() => void runMaintenance('purge')}>
            清理过期会话
          </button>
          <button
            type="button"
            disabled={busy}
            className={action}
            onClick={() => setConfirmAction('clearSessions')}
          >
            仅清理全部录屏与报告（保留模型 Key 与 Skill）
          </button>
          <button
            type="button"
            disabled={busy}
            className="btn btn-danger btn-inline"
            onClick={() => setConfirmAction('clear')}
          >
            彻底重置扩展
          </button>
        </div>
        {confirmAction === 'clearSessions' && (
          <div role="group" aria-label="确认清理全部录屏与报告" className="space-y-3 rounded-lg border p-3">
            <p className="text-sm">
              将删除本地所有录制视频、截图、转写与历史报告，但<strong>完整保留</strong>已配置的模型连接、API Key、自定义 Skill 与偏好设置。
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                className="btn btn-primary btn-inline"
                onClick={() => void runMaintenance('clearSessions')}
              >
                确认仅清理录屏与报告
              </button>
              <button type="button" disabled={busy} className={action} onClick={() => setConfirmAction(undefined)}>
                取消
              </button>
            </div>
          </div>
        )}
        {confirmAction === 'clear' && (
          <div role="group" aria-label="确认彻底重置扩展" className="space-y-3 rounded-lg border p-3">
            <p className="text-sm text-[var(--danger-text)]">
              高危操作：将清空所有录制、报告、偏好、<strong>全部模型连接与 API Key</strong>、自定义 Skill 和本地 Whisper 缓存。
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                className={`${action} bg-red-700 font-medium text-white`}
                onClick={() => void runMaintenance('clear')}
              >
                确认彻底重置
              </button>
              <button type="button" disabled={busy} className={action} onClick={() => setConfirmAction(undefined)}>
                取消
              </button>
            </div>
          </div>
        )}
      </section>
      {status && (
        <p role="status" className="text-sm text-neutral-700">
          {status}
        </p>
      )}
    </section>
  );
}
