import type { FormEvent } from 'react';
import { canStartAsrProcessing } from '../analysisRequest';
import type { useAnalysisSources } from '../hooks/useAnalysisSources';

export function AnalysisForm({
  settings,
  busy,
  start,
  stop,
  clearCache,
  submitLabel = '重新转写',
}: {
  settings: ReturnType<typeof useAnalysisSources>;
  busy: boolean;
  start(event: FormEvent<HTMLFormElement>): Promise<void>;
  stop?: () => void;
  clearCache(): Promise<void>;
  submitLabel?: string;
}) {
  const {
    source,
    provider,
    profile,
    profiles,
    profileId,
    baseUrl,
    modelId,
    apiKey,
    redact,
    settingsReady,
    sourceReady,
    selectProvider,
    selectProfile,
    selectRedaction,
    selectSource,
    setBaseUrl,
    setModelId,
    setApiKey,
  } = settings;

  return (
    <form onSubmit={(event) => void start(event)}>
      <fieldset
        disabled={busy || !canStartAsrProcessing(settingsReady, sourceReady)}
        className="grid min-w-0 gap-2.5"
      >
        <label className="grid gap-1 text-xs font-medium text-[var(--text-primary)]">
          转写方式
          <select
            className="input input-sm"
            value={source}
            onChange={(event) => void selectSource(event.target.value as typeof source)}
          >
            <option value="independent">独立云端配置</option>
            <option value="profile">复用主模型连接</option>
            <option value="local">本地 Whisper</option>
          </select>
        </label>

        {source === 'independent' && (
          <>
            <label className="grid gap-1 text-xs font-medium text-[var(--text-primary)]">
              服务商
              <select
                className="input input-sm"
                value={provider}
                onChange={(event) => selectProvider(event.target.value as typeof provider)}
              >
                <option value="openai">OpenAI Whisper</option>
                <option value="groq">Groq Whisper</option>
                <option value="zhipu">智谱 GLM-ASR</option>
                <option value="gemini">Gemini Flash-Lite</option>
                <option value="custom">自定义 OpenAI-Compatible</option>
              </select>
            </label>
            <label className="grid gap-1 text-xs font-medium text-[var(--text-primary)]">
              Base URL
              <input
                className="input input-sm"
                type="url"
                required
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-[var(--text-primary)]">
              API Key
              <input
                className="input input-sm"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </label>
          </>
        )}

        {source === 'profile' && (
          <div className="grid gap-1">
            <label className="grid gap-1 text-xs font-medium text-[var(--text-primary)]">
              主模型配置
              <select
                className="input input-sm"
                value={profileId}
                required
                onChange={(event) => selectProfile(event.target.value)}
              >
                <option value="">选择已保存的连接</option>
                {profiles.map(({ id, profileName }) => (
                  <option key={id} value={id}>
                    {profileName}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="justify-self-start text-xs text-[var(--accent-text)] underline"
              onClick={() => void chrome.runtime.openOptionsPage()}
            >
              管理主模型配置
            </button>
          </div>
        )}

        {source !== 'local' ? (
          <>
            <p className="text-xs leading-5 text-[var(--text-secondary)]">
              {source === 'profile' && profile
                ? `本次录制使用「${profile.profileName}」的服务 ${profile.baseUrl}。首次请求需授予域名访问权限。`
                : '请选择本次转写的云端服务。首次请求需授予对应域名访问权限。'}
            </p>
            <label className="grid gap-1 text-xs font-medium text-[var(--text-primary)]">
              模型 ID
              <input
                className="input input-sm"
                value={modelId}
                required
                onChange={(event) => setModelId(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={redact}
                onChange={(event) => selectRedaction(event.target.checked)}
              />
              发送前脱敏文本
            </label>
            <p className="break-words text-xs leading-5 text-[var(--text-secondary)]">
              开始后会将麦克风音轨发送至所选服务。脱敏仅处理文字。
            </p>
          </>
        ) : (
          <div className="space-y-2">
            <p className="text-xs leading-5 text-[var(--text-secondary)]">
              首次使用会下载 Whisper 模型权重到本地缓存。转写完全在设备本地完成，录音不上传云端。
            </p>
            <button
              className="btn btn-secondary btn-sm"
              type="button"
              disabled={busy || !settingsReady}
              onClick={() => void selectSource('independent')}
            >
              切换到云端 ASR
            </button>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            className="btn btn-primary btn-sm"
            type="submit"
            disabled={busy || !settingsReady}
          >
            {submitLabel}
          </button>
          {source === 'local' && (
            <button
              className="btn btn-secondary btn-sm"
              type="button"
              onClick={() => void clearCache()}
            >
              清空模型缓存
            </button>
          )}
        </div>
      </fieldset>
      {busy && stop && (
        <div className="mt-2">
          <button type="button" className="btn btn-danger btn-sm" onClick={stop}>
            停止转写
          </button>
        </div>
      )}
    </form>
  );
}
