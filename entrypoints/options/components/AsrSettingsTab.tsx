import type { AsrPreset } from '../../../src/asr/presets';
import { useAsrSettings } from '../hooks/useAsrSettings';

const input = 'input mt-1';
const action = 'btn btn-secondary btn-inline';

const PRESET_NAMES: Record<AsrPreset, string> = {
  openai: 'OpenAI Whisper',
  groq: 'Groq Whisper',
  siliconflow: '硅基流动 SenseVoice / Whisper',
  dashscope: '通义千问 DashScope',
  zhipu: '智谱 GLM-ASR',
  gemini: 'Google Gemini 音频直转',
  custom: '自定义 OpenAI-Compatible',
};

export function AsrSettingsTab() {
  const { status, state } = useAsrSettings();
  if (!state) {
    return (
      <section aria-busy={!status} className="rounded-lg border bg-white p-5">
        {status || '正在读取语音识别设置…'}
      </section>
    );
  }
  const {
    asr,
    activePreset,
    profiles,
    selectedProfile,
    cache,
    busy,
    preloading,
    newKey,
    setNewKey,
    modelId,
    setModelId,
    baseUrl,
    setBaseUrl,
    savedKey,
    hasCloudChanges,
    selectPreset,
    reuseModelId,
    setReuseModelId,
    selectReuseProfile,
    saveReuseModel,
    update,
    saveCloud,
    testAsr,
    preloadWhisper,
    clearCache,
  } = state;

  return (
    <section className="space-y-5 rounded-lg border bg-white p-4 sm:p-5">
      <header>
        <h2 className="text-lg font-semibold">语音识别</h2>
        <p className="mt-1 text-sm text-neutral-600">所选设置会用于新录制与重新处理的会话。</p>
      </header>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-medium">默认模式</legend>
        {(
          [
            ['local_whisper', '本地 Whisper'],
            ['reuse_profile', '复用主模型'],
            ['cloud', '独立云端'],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="flex min-h-11 items-center gap-2 rounded-lg border p-3 text-sm">
            <input
              type="radio"
              name="asr-mode"
              checked={asr.mode === value}
              onChange={() => void update({ mode: value })}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {asr.mode === 'cloud' && (
        <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium">
            服务预设
            <select
              className={input}
              value={activePreset}
              onChange={(event) => selectPreset(event.target.value as AsrPreset)}
            >
              {(Object.entries(PRESET_NAMES) as Array<[AsrPreset, string]>).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">
            模型 ID
            <input
              className={input}
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
            />
          </label>
          <label className="text-sm font-medium sm:col-span-2">
            Base URL
            <input
              type="url"
              className={input}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
            <label className="min-w-40 flex-1 text-sm font-medium">
              独立 API Key
              <input
                type="password"
                autoComplete="new-password"
                className={input}
                value={newKey}
                placeholder={savedKey ? '已保存 · 留空可沿用' : '粘贴转写服务 API Key'}
                onChange={(event) => setNewKey(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn btn-primary btn-inline"
              disabled={!hasCloudChanges}
              onClick={() => void saveCloud()}
            >
              保存转写设置
            </button>
          </div>
          {activePreset !== asr.preset && (
            <p className="text-xs text-neutral-600 sm:col-span-2">
              已暂存切换后的预设草稿，点击「保存转写设置」后生效，未保存前原配置与密钥不会被覆盖。
            </p>
          )}
        </fieldset>
      )}
      {asr.mode === 'reuse_profile' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">
            转写连接
            <select
              className={input}
              disabled={busy}
              value={asr.profileId && profiles.some(({ id }) => id === asr.profileId) ? asr.profileId : ''}
              onChange={(event) => selectReuseProfile(event.target.value)}
            >
              <option value="">
                {selectedProfile && !asr.profileId
                  ? `自动 · ${selectedProfile.profileName}`
                  : '自动使用 ASR 角色或默认主模型'}
              </option>
              {profiles.map(({ id, profileName }) => (
                <option key={id} value={id}>
                  {profileName}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end gap-2">
            <label className="min-w-0 flex-1 text-sm font-medium">
              转写模型 ID
              <input
                className={input}
                disabled={busy}
                value={reuseModelId}
                placeholder="whisper-1"
                onChange={(event) => setReuseModelId(event.target.value)}
              />
            </label>
            <button
              type="button"
              className={action}
              disabled={busy || !reuseModelId.trim()}
              onClick={() => void saveReuseModel()}
            >
              保存模型
            </button>
          </div>
          <p className="text-xs text-neutral-600 sm:col-span-2">
            复用所选连接的 Base URL 与密钥；OpenAI 兼容连接默认使用 <code>whisper-1</code>，避免直接将对话模型 ID 发送到 <code>/audio/transcriptions</code> 触发 404。
          </p>
        </div>
      )}
      {asr.mode === 'local_whisper' ? (
        <div className="space-y-3 rounded-lg bg-neutral-50 p-3">
          <p className="text-sm text-neutral-700">
            音频在本机处理。
            {cache?.ok
              ? cache.ready
                ? '模型已缓存就绪。'
                : cache.present
                  ? '模型下载尚未完成。'
                  : '尚未缓存本地模型。'
              : '模型缓存状态不可用。'}
          </p>
          <p className="text-xs text-neutral-600">
            首次使用需从 HuggingFace 下载约 40MB 模型权重并缓存至本地；国内无代理环境推荐切换到「独立云端」ASR（如硅基流动、通义千问或智谱）。
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary btn-inline"
              disabled={busy}
              onClick={() => void preloadWhisper()}
            >
              {preloading ? '正在下载…' : '预下载并检测本地模型'}
            </button>
            {cache?.present && (
              <button type="button" className={action} disabled={busy} onClick={() => void clearCache()}>
                清除 Whisper 缓存
              </button>
            )}
            <button
              type="button"
              className={action}
              disabled={busy}
              onClick={() => void update({ mode: 'cloud' })}
            >
              切换到云端 ASR
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={action} disabled={busy} onClick={() => void testAsr()}>
            {busy ? '正在测试…' : '测试语音转写'}
          </button>
          <p className="text-sm text-neutral-600">测试会向所选服务发送一段合成语音。</p>
        </div>
      )}
      {status && (
        <p role="status" className="text-sm text-neutral-700">
          {status}
        </p>
      )}
    </section>
  );
}
