import { useModelProfiles } from '../hooks/useModelProfiles';
import { ModelProfileForm, PROTOCOL_LABELS } from './ModelProfileForm';
import { RoleBindings } from './RoleBindings';
import { useState } from 'react';

const PRESET_HINTS: Record<string, string> = {
  'builtin:openai-gpt-4o': 'GPT-4o / o3 · 多图工具',
  'builtin:gemini-3.8-flash': '原生视频 · Files API',
  'builtin:glm-4.6v': 'GLM-4.6V · 视频互斥',
  'builtin:glm-5v-turbo': 'GLM-5V-Turbo · 高速多图',
  'builtin:deepseek-chat': 'Chat / Reasoner · 推理',
  'builtin:dashscope-qwen': 'qwen-vl-max / qwen3',
  'builtin:siliconflow': '多模型聚合 · 兼容接口',
  'builtin:openrouter': '全球模型聚合路由',
  'builtin:xai-grok': '多图 · OpenAI 兼容',
  'builtin:ollama-local': '零密钥 · 本地模型',
};

function sameOrigin(left: string, right: string) {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

export function ModelConnectionsTab() {
  const [selectedPreset, setSelectedPreset] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const {
    profiles,
    editing,
    draft,
    defaultId,
    models,
    status,
    error,
    busy,
    checking,
    invalidateCheck,
    change,
    edit,
    checkDraft,
    save,
    remove,
    setDefault,
  } = useModelProfiles();
  const savedProfiles = profiles.filter((profile) => !profile.builtIn);
  const builtInProfiles = profiles.filter((profile) => profile.builtIn);
  const originChanged = Boolean(
    editing?.hasKey && draft.baseUrl.trim() && !sameOrigin(editing.baseUrl, draft.baseUrl),
  );
  return (
    <section className="space-y-5">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">快速使用预设</h2>
        <div className="model-presets">
          {builtInProfiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              className="model-preset"
              aria-pressed={selectedPreset === profile.id && draft.modelId === profile.modelId && draft.baseUrl === profile.baseUrl}
              aria-label={profile.profileName}
              onClick={() => { setSelectedPreset(profile.id); edit(profile); }}
            >
              <strong>{profile.profileName}</strong>
              <span>{PRESET_HINTS[profile.id] ?? PROTOCOL_LABELS[profile.protocol]}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secondary btn-inline text-sm"
            onClick={() => { setSelectedPreset(''); edit(); }}
          >
            自定义 OpenAI-Compatible
          </button>
        </div>
      </section>
      {savedProfiles.length > 0 && (
        <ul aria-label="已保存的连接" className="divide-y rounded-lg border bg-white">
          {savedProfiles.map((profile) => (
            <li key={profile.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="min-w-0">
                <p className="font-medium">
                  {profile.profileName}{' '}
                  {defaultId === profile.id && <span className="text-sm text-blue-800">★ 默认主模型</span>}
                </p>
                <p className="mt-1 text-xs text-neutral-600">
                  <span className="badge badge-brand">{PROTOCOL_LABELS[profile.protocol]}</span> <code>{profile.modelId}</code>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm text-blue-800">
                {defaultId !== profile.id && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void setDefault(profile.id)}>
                    设为默认
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label={`编辑 ${profile.profileName}`}
                  onClick={() => { setSelectedPreset(''); setConfirmDeleteId(undefined); edit(profile); }}
                >
                  编辑
                </button>
                {confirmDeleteId === profile.id ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => {
                        setConfirmDeleteId(undefined);
                        void remove(profile);
                      }}
                    >
                      确认删除？
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setConfirmDeleteId(undefined)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm text-red-800"
                    aria-label={`删除 ${profile.profileName}`}
                    onClick={() => setConfirmDeleteId(profile.id)}
                  >
                    删除
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ModelProfileForm
        draft={draft}
        change={change}
        savedKey={Boolean(editing?.hasKey && sameOrigin(editing.baseUrl, draft.baseUrl))}
        originChanged={originChanged}
        models={models}
        busy={busy}
        checking={checking}
        status={status}
        error={error}
        onSave={(event) => void save(event)}
        onCheck={(kind) => void checkDraft(kind)}
        onCancelCheck={invalidateCheck}
      />
      <RoleBindings profiles={savedProfiles} editingProfileId={editing?.id} />
    </section>
  );
}
