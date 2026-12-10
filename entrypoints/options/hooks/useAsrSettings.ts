import { useEffect, useState } from 'react';
import { ASR_PRESETS, defaultReuseAsrModelId, type AsrPreset } from '../../../src/asr/presets';
import { preloadLocalWhisperInWorker } from '../../../src/asr/localWhisper';
import {
  endpointOriginPattern,
  type AnalysisRequest,
  type ModelProfileSummary,
} from '../../../src/shared/analysisProtocol';
import { makeEnvelope } from '../../../src/shared/protocol';
import { getModelRoleAssignments, getModelRolesEnabled } from '../../../src/storage/modelProfiles';
import { getSettings, updateSettings, type Settings } from '../../../src/storage/settings';
import { readProfiles } from './useModelProfiles';

const sampleUrl = new URL('../assets/asr-test.wav', import.meta.url).href;

interface CacheStatus {
  ok: boolean;
  ready?: boolean;
  present?: boolean;
  error?: string;
}

interface PresetDraft {
  baseUrl: string;
  modelId: string;
  apiKey: string;
}

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

async function readCacheState(): Promise<CacheStatus | undefined> {
  return chrome.runtime.sendMessage(makeEnvelope('wl/panel', 'get-local-whisper-cache', {}));
}

async function encodeSample(): Promise<string> {
  const response = await fetch(sampleUrl);
  if (!response.ok) throw new Error('无法读取测试音频');
  const bytes = new Uint8Array(await response.arrayBuffer());
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

export function useAsrSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [profiles, setProfiles] = useState<ModelProfileSummary[]>([]);
  const [roleId, setRoleId] = useState<string>();
  const [cache, setCache] = useState<CacheStatus>();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [preloading, setPreloading] = useState(false);
  const [draftPreset, setDraftPreset] = useState<AsrPreset>();
  const [presetDrafts, setPresetDrafts] = useState<Partial<Record<AsrPreset, PresetDraft>>>({});
  const [reuseModelDraft, setReuseModelDraft] = useState<string>();

  useEffect(() => {
    let active = true;
    void getSettings()
      .then((value) => {
        if (active) setSettings(value);
      })
      .catch(() => {
        if (active) setStatus('无法读取语音识别设置');
      });
    void readCacheState()
      .then((value) => {
        if (active) setCache(value);
      })
      .catch(() => undefined);
    void readProfiles()
      .then((items) => {
        if (active) setProfiles(items.filter(({ builtIn }) => !builtIn));
      })
      .catch(() => undefined);
    void Promise.all([getModelRolesEnabled(), getModelRoleAssignments()])
      .then(([enabled, roles]) => {
        if (active && enabled) setRoleId(roles.asr);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function update(patch: Partial<Settings['asrDefaults']>) {
    try {
      const saved = await updateSettings({ asrDefaults: patch });
      setSettings(saved);
      setStatus('设置已保存');
      return true;
    } catch {
      setStatus('请检查转写地址和模型 ID。');
      return false;
    }
  }

  if (!settings) return { status, state: undefined };
  const asr = settings.asrDefaults;
  const activePreset: AsrPreset = draftPreset ?? asr.preset;
  const presetConfig = activePreset === 'custom' ? undefined : ASR_PRESETS[activePreset];
  const cachedDraft = presetDrafts[activePreset];
  const baseUrl =
    cachedDraft?.baseUrl ??
    (activePreset === asr.preset ? asr.baseUrl : presetConfig?.baseUrl ?? asr.baseUrl);
  const modelId =
    cachedDraft?.modelId ??
    (activePreset === asr.preset ? asr.modelId : presetConfig?.modelId ?? asr.modelId);
  const newKey = cachedDraft?.apiKey ?? '';
  const savedKey =
    activePreset === asr.preset && sameOrigin(baseUrl, asr.baseUrl) ? asr.apiKey : undefined;

  const suggestedId = asr.profileId ?? roleId ?? settings.defaultModelProfileId;
  const selectedProfile = profiles.find(({ id }) => id === suggestedId);
  const reuseModelId =
    reuseModelDraft ?? asr.reuseModelId ?? defaultReuseAsrModelId(selectedProfile);

  const hasCloudChanges =
    activePreset !== asr.preset ||
    baseUrl !== asr.baseUrl ||
    modelId !== asr.modelId ||
    newKey.trim().length > 0;

  function patchActivePresetDraft(patch: Partial<PresetDraft>) {
    setPresetDrafts((prev) => ({
      ...prev,
      [activePreset]: {
        baseUrl: prev[activePreset]?.baseUrl ?? baseUrl,
        modelId: prev[activePreset]?.modelId ?? modelId,
        apiKey: prev[activePreset]?.apiKey ?? newKey,
        ...patch,
      },
    }));
  }

  function selectPreset(next: AsrPreset) {
    setPresetDrafts((prev) => {
      const withCurrent: Partial<Record<AsrPreset, PresetDraft>> = {
        ...prev,
        [activePreset]: { baseUrl, modelId, apiKey: newKey },
      };
      if (!withCurrent[next]) {
        const nextConfig = next === 'custom' ? undefined : ASR_PRESETS[next];
        withCurrent[next] = {
          baseUrl: next === asr.preset ? asr.baseUrl : nextConfig?.baseUrl ?? asr.baseUrl,
          modelId: next === asr.preset ? asr.modelId : nextConfig?.modelId ?? '',
          apiKey: '',
        };
      }
      return withCurrent;
    });
    setDraftPreset(next);
    setStatus('');
  }

  function selectReuseProfile(profileId: string) {
    const nextProfile = profiles.find(({ id }) => id === profileId);
    const nextModel = defaultReuseAsrModelId(nextProfile ?? selectedProfile);
    setReuseModelDraft(nextModel);
    void update({ profileId: profileId || undefined, reuseModelId: nextModel });
  }

  async function saveReuseModel() {
    const trimmed = reuseModelId.trim();
    if (!trimmed) {
      setStatus('请填写转写模型 ID。');
      return;
    }
    if (await update({ reuseModelId: trimmed })) {
      setReuseModelDraft(undefined);
    }
  }

  async function saveCloud() {
    try {
      endpointOriginPattern(baseUrl);
      const effectiveKey = newKey.trim() || savedKey;
      if (
        await update({
          preset: activePreset,
          baseUrl: baseUrl.trim(),
          modelId: modelId.trim(),
          apiKey: effectiveKey,
        })
      ) {
        setDraftPreset(undefined);
        setPresetDrafts((prev) => {
          const next = { ...prev };
          delete next[activePreset];
          return next;
        });
      }
    } catch {
      setStatus('请填写有效的转写地址。');
    }
  }

  async function testAsr() {
    setBusy(true);
    setStatus('');
    try {
      let source: Exclude<AnalysisRequest['source'], { kind: 'local' }>;
      let endpoint = baseUrl;
      if (asr.mode === 'reuse_profile') {
        if (!selectedProfile) throw new Error('请先选择一条已保存的模型连接。');
        source = {
          kind: 'profile',
          profileId: selectedProfile.id,
          modelId: reuseModelId.trim() || defaultReuseAsrModelId(selectedProfile),
        };
        endpoint = selectedProfile.baseUrl;
      } else {
        source = {
          kind: 'independent',
          protocol: presetConfig?.protocol ?? 'openai_compatible',
          baseUrl,
          modelId,
          apiKey: newKey.trim() || savedKey,
        };
      }
      if (!(await chrome.permissions.request({ origins: [endpointOriginPattern(endpoint)] })))
        throw new Error('未授权访问此转写服务。');
      const result = (await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'test-asr-settings', {
          source,
          audioData: await encodeSample(),
          mimeType: 'audio/wav',
        }),
      )) as { ok: boolean; transcript?: string; latencyMs?: number; error?: string } | undefined;
      if (!result?.ok) throw new Error(result?.error ?? '转写测试未完成。');
      setStatus(`转写成功 · ${result.latencyMs ?? 0}ms${result.transcript ? ` · ${result.transcript}` : ''}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '转写测试失败。');
    } finally {
      setBusy(false);
    }
  }

  async function preloadWhisper() {
    setBusy(true);
    setPreloading(true);
    setStatus('正在下载并初始化本地 Whisper 模型（约 40MB）…');
    try {
      await preloadLocalWhisperInWorker((progress) => {
        if (typeof progress.progress === 'number' && Number.isFinite(progress.progress)) {
          setStatus(`正在预下载本地 Whisper 模型 · ${Math.round(progress.progress)}%`);
        }
      });
      setCache(await readCacheState());
      setStatus('本地 Whisper 模型已下载并就绪，离线也可转写。');
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : '本地模型预下载失败，国内无代理环境建议切换到云端 ASR。',
      );
    } finally {
      setPreloading(false);
      setBusy(false);
    }
  }

  async function clearCache() {
    setBusy(true);
    try {
      const result = (await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'clear-local-whisper-cache', {}),
      )) as CacheStatus | undefined;
      if (!result?.ok) throw new Error(result?.error ?? '无法清除本地模型缓存。');
      setCache(await readCacheState());
      setStatus('本地 Whisper 缓存已清除');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '缓存清除失败');
    } finally {
      setBusy(false);
    }
  }

  return {
    status,
    state: {
      asr,
      activePreset,
      profiles,
      selectedProfile,
      cache,
      busy,
      preloading,
      newKey,
      setNewKey: (apiKey: string) => patchActivePresetDraft({ apiKey }),
      modelId,
      setModelId: (nextModelId: string) => patchActivePresetDraft({ modelId: nextModelId }),
      baseUrl,
      setBaseUrl: (nextBaseUrl: string) => patchActivePresetDraft({ baseUrl: nextBaseUrl }),
      savedKey,
      hasCloudChanges,
      selectPreset,
      reuseModelId,
      setReuseModelId: setReuseModelDraft,
      selectReuseProfile,
      saveReuseModel,
      update,
      saveCloud,
      testAsr,
      preloadWhisper,
      clearCache,
    },
  };
}
