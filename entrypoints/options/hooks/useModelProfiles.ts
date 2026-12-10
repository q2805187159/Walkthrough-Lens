import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  endpointOriginPattern,
  ModelListResultSchema,
  ModelProbeResultSchema,
  ModelProfileSummarySchema,
  ModelProfilesResultSchema,
  type ModelProfileSummary,
} from '../../../src/shared/analysisProtocol';
import { makeEnvelope } from '../../../src/shared/protocol';
import { getSettings, updateSettings } from '../../../src/storage/settings';
import { requestOverrides, type ConnectionDraft, type HeaderRow } from '../components/ModelProfileForm';

const freshDraft = (): ConnectionDraft => ({
  profileName: '',
  protocol: 'openai_compatible',
  baseUrl: '',
  modelId: '',
  apiKey: '',
  headers: [],
  extraBody: '',
  timeoutSeconds: '180',
  thinkingDepth: 'default',
  capabilities: {
    supportsNativeVideo: 'none',
    supportsMixedVideoAndImage: false,
    supportsMultiImage: true,
    maxImagesPerTurn: 8,
    supportsNativeAudio: false,
    supportsStructuredOutput: 'json_object',
    supportsToolCalling: true,
    maxPayloadMB: 20,
  },
});

export async function readProfiles() {
  const result: unknown = await chrome.runtime.sendMessage(makeEnvelope('wl/panel', 'list-model-profiles', {}));
  return ModelProfilesResultSchema.parse(result);
}

function headerRows(headers: Record<string, string>): HeaderRow[] {
  return Object.entries(headers).map(([name, value]) => ({ id: crypto.randomUUID(), name, value }));
}

export function useModelProfiles() {
  const [profiles, setProfiles] = useState<ModelProfileSummary[]>([]);
  const [editing, setEditing] = useState<ModelProfileSummary>();
  const [draft, setDraft] = useState(freshDraft);
  const [defaultId, setDefaultId] = useState<string>();
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    let mounted = true;
    void Promise.all([readProfiles(), getSettings()])
      .then(([items, settings]) => {
        if (!mounted) return;
        setProfiles(items);
        setDefaultId(settings.defaultModelProfileId);
      })
      .catch(() => {
        if (mounted) setError('无法读取已保存的连接');
      });
    return () => {
      mounted = false;
    };
  }, []);

  function invalidateCheck() {
    revision.current += 1;
    setChecking(false);
    setStatus('');
  }

  function change<K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]) {
    invalidateCheck();
    setDraft((current) => ({
      ...current,
      [key]: value,
    }));
    setError('');
    if (key === 'baseUrl' || key === 'protocol') setModels([]);
  }

  function edit(profile?: ModelProfileSummary) {
    invalidateCheck();
    setEditing(profile?.builtIn ? undefined : profile);
    setDraft(
      profile
        ? {
            profileName: profile.profileName,
            protocol: profile.protocol,
            baseUrl: profile.baseUrl,
            modelId: profile.modelId,
            apiKey: '',
            headers: headerRows(profile.customHeaders),
            extraBody: Object.keys(profile.extraBody).length ? JSON.stringify(profile.extraBody, null, 2) : '',
            thinkingDepth: profile.thinkingDepth ?? (profile.builtIn ? 'default' : undefined),
            timeoutSeconds: String((profile.timeoutMs ?? 180_000) / 1000),
            capabilities: profile.capabilities,
          }
        : freshDraft(),
    );
    setError('');
    setModels([]);
  }

  function payload(needsModel: boolean) {
    const timeoutMs = Number(draft.timeoutSeconds) * 1000;
    const modelId = draft.modelId.trim();
    if (needsModel && !modelId) throw new Error('请输入模型 ID');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 15_000 || timeoutMs > 300_000) {
      throw new Error('请求超时应设为 15–300 秒');
    }
    return {
      profileName: draft.profileName.trim() || '临时连接',
      protocol: draft.protocol,
      baseUrl: draft.baseUrl.trim(),
      modelId,
      id: editing?.id ?? crypto.randomUUID(),
      ...(draft.apiKey.trim() && { apiKey: draft.apiKey.trim() }),
      builtIn: false,
      capabilities: draft.capabilities,
      timeoutMs,
      thinkingDepth: draft.thinkingDepth,
      extraBody: requestOverrides(draft.extraBody),
      customHeaders: Object.fromEntries(
        draft.headers.filter(({ name }) => name.trim()).map(({ name, value }) => [name.trim(), value]),
      ),
    };
  }

  async function checkDraft(kind: 'list' | 'probe') {
    const token = ++revision.current;
    setChecking(true);
    setStatus('');
    try {
      const body = payload(kind === 'probe');
      const origin = endpointOriginPattern(body.baseUrl);
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (token !== revision.current) return;
      if (!granted) {
        setStatus('未授权访问此域名');
        return;
      }
      const result: unknown = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', kind === 'list' ? 'list-models-draft' : 'probe-model-draft', { draft: body }),
      );
      if (token !== revision.current) return;
      if (kind === 'list') {
        if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
          throw new Error(result.error);
        }
        const { models: found } = ModelListResultSchema.parse(result);
        setModels(found);
        setStatus(found.length ? `已找到 ${found.length} 个模型` : '此连接未返回模型');
      } else {
        const probe = ModelProbeResultSchema.parse(result);
        setStatus(
          probe.ok ? `连通成功 · ${probe.latencyMs ?? 0}ms${probe.tested?.includes('text') ? ' · 文本响应已验证' : ''}` : (probe.error ?? '连通失败'),
        );
      }
    } catch (cause) {
      if (token === revision.current) setStatus(cause instanceof Error ? cause.message : '请求失败');
    } finally {
      if (token === revision.current) setChecking(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    invalidateCheck();
    setBusy(true);
    setError('');
    try {
      const body = payload(true);
      if (!(await chrome.permissions.request({ origins: [endpointOriginPattern(body.baseUrl)] }))) {
        setError('未授权访问此域名，连接未保存');
        return;
      }
      const saved = ModelProfileSummarySchema.parse(
        await chrome.runtime.sendMessage(makeEnvelope('wl/panel', 'save-model-profile', body)),
      );
      setProfiles((items) => [...items.filter((item) => item.id !== saved.id), saved]);
      setDefaultId((await getSettings()).defaultModelProfileId);
      edit(saved);
      setStatus('连接已保存');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function remove(profile: ModelProfileSummary) {
    try {
      await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'delete-model-profile', { profileId: profile.id }),
      );
      setProfiles((items) => items.filter((item) => item.id !== profile.id));
      setDefaultId((await getSettings()).defaultModelProfileId);
      if (profile.id === editing?.id) edit();
    } catch {
      setError('无法删除连接');
    }
  }

  async function setDefault(profileId: string) {
    try {
      await updateSettings({ defaultModelProfileId: profileId });
      setDefaultId(profileId);
    } catch {
      setError('无法设置默认连接');
    }
  }

  return {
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
  };
}
