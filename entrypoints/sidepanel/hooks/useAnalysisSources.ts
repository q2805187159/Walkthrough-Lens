import { useEffect, useState } from 'react';
import { z } from 'zod';
import { ASR_PRESETS, defaultReuseAsrModelId, type AsrPreset } from '../../../src/asr/presets';
import { makeEnvelope } from '../../../src/shared/protocol';
import { getModelRoleAssignments, getModelRolesEnabled } from '../../../src/storage/modelProfiles';
import { getSettings } from '../../../src/storage/settings';
import { sourceForStoredAsrMode, type AsrSource } from '../analysisRequest';

const ProfileListSchema = z.array(
  z.object({
    id: z.string(),
    profileName: z.string(),
    protocol: z.string(),
    baseUrl: z.string(),
    modelId: z.string(),
  }),
);

export function useAnalysisSources(sessionId: string, setError: (message: string) => void) {
  const [source, setSource] = useState<AsrSource>('local');
  const [provider, setProvider] = useState<AsrPreset>('openai');
  const [profiles, setProfiles] = useState<z.infer<typeof ProfileListSchema>>([]);
  const [profileId, setProfileId] = useState('');
  const [baseUrl, setBaseUrl] = useState<string>(ASR_PRESETS.openai.baseUrl);
  const [modelId, setModelId] = useState<string>(ASR_PRESETS.openai.modelId);
  const [apiKey, setApiKey] = useState('');
  const [redact, setRedact] = useState(true);
  const [settingsReady, setSettingsReady] = useState(false);
  const [sourceReady, setSourceReady] = useState(true);
  const [draftChanged, setDraftChanged] = useState(false);
  const profile = profiles.find(({ id }) => id === profileId);

  useEffect(() => {
    let mounted = true;
    async function loadProfiles() {
      const raw: unknown = await chrome.runtime.sendMessage(
        makeEnvelope('wl/panel', 'list-asr-profiles', {}),
      );
      const result = ProfileListSchema.safeParse(raw);
      return result.success ? result.data : [];
    }
    const refreshProfiles = () => {
      void loadProfiles().then((nextProfiles) => {
        if (mounted) setProfiles(nextProfiles);
      }).catch(() => undefined);
    };
    window.addEventListener('focus', refreshProfiles);
    void Promise.all([getSettings(), loadProfiles()])
      .then(async ([settings, availableProfiles]) => {
        if (!mounted) return;
        setProfiles(availableProfiles);
        setRedact(settings.privacyRedactionEnabled);
        const defaults = settings.asrDefaults;
        const nextSource = sourceForStoredAsrMode(defaults.mode);
        setSource(nextSource);
        setProvider(defaults.preset);
        setBaseUrl(defaults.baseUrl);
        setModelId(defaults.modelId);
        setApiKey(defaults.apiKey ?? '');
        let selectedProfileId = defaults.profileId ?? '';
        if (nextSource === 'profile' && !defaults.profileId) {
          try {
            const [enabled, assignments] = await Promise.all([
              getModelRolesEnabled(),
              getModelRoleAssignments(),
            ]);
            if (enabled && assignments.asr) selectedProfileId = assignments.asr;
          } catch {
            // Fall back to the main model preference when role assignments are unavailable.
          }
        }
        if (nextSource === 'profile' && !selectedProfileId) {
          selectedProfileId = settings.defaultModelProfileId ?? '';
        }
        const selectedProfile = availableProfiles.find(({ id }) => id === selectedProfileId)
          ?? (nextSource === 'profile' ? availableProfiles[0] : undefined);
        setProfileId(selectedProfile?.id ?? selectedProfileId);
        if (nextSource === 'profile' && selectedProfile) {
          setModelId(defaults.reuseModelId ?? defaultReuseAsrModelId(selectedProfile));
        }
      })
      .catch(() => {
        if (mounted) setError('无法读取转写默认配置。当前使用本地 Whisper，云端转写不会自动启动。');
      })
      .finally(() => {
        if (mounted) setSettingsReady(true);
      });
    return () => {
      mounted = false;
      window.removeEventListener('focus', refreshProfiles);
    };
  }, [sessionId, setError]);

  function selectProvider(next: AsrPreset) {
    setDraftChanged(true);
    setProvider(next);
    setApiKey('');
    if (next !== 'custom') {
      setBaseUrl(ASR_PRESETS[next].baseUrl);
      setModelId(ASR_PRESETS[next].modelId);
    }
  }

  async function selectSource(next: typeof source) {
    setDraftChanged(true);
    setSourceReady(false);
    setSource(next);
    try {
      if (next === 'profile') {
        const [enabled, assignments, settings] = await Promise.all([
          getModelRolesEnabled(),
          getModelRoleAssignments(),
          getSettings(),
        ]);
        const roleProfile = enabled && assignments.asr
          ? profiles.find(({ id }) => id === assignments.asr)
          : undefined;
        const defaultProfile = profiles.find(({ id }) => id === settings.defaultModelProfileId);
        const selected = roleProfile ?? profile ?? defaultProfile ?? profiles[0];
        if (selected) {
          setProfileId(selected.id);
          setModelId(settings.asrDefaults.reuseModelId ?? defaultReuseAsrModelId(selected));
        }
      }
    } catch {
      setError('无法读取已保存的转写连接');
    } finally {
      setSourceReady(true);
    }
  }

  function selectProfile(id: string) {
    setDraftChanged(true);
    const next = profiles.find((candidate) => candidate.id === id);
    setProfileId(id);
    setModelId(next ? defaultReuseAsrModelId(next) : '');
  }

  function selectRedaction(enabled: boolean) {
    setDraftChanged(true);
    setRedact(enabled);
  }

  function changeBaseUrl(value: string) {
    setDraftChanged(true);
    try {
      if (new URL(value).origin !== new URL(baseUrl).origin) setApiKey('');
    } catch {
      setApiKey('');
    }
    setBaseUrl(value);
  }

  return {
    source, provider, profiles, profileId, profile, baseUrl, modelId, apiKey, redact,
    settingsReady, sourceReady, draftChanged, selectProvider, selectProfile, selectRedaction, selectSource,
    setBaseUrl: changeBaseUrl,
    setModelId: (value: string) => { setDraftChanged(true); setModelId(value); },
    setApiKey: (value: string) => { setDraftChanged(true); setApiKey(value); },
  };
}
