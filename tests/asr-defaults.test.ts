import { afterEach, expect, it, vi } from 'vitest';
import { resolveAsrDefaults } from '../src/background/analysisCloud';
import { ModelProfileSchema } from '../src/types/schema';

const models = [
  ModelProfileSchema.parse({ id: 'primary', profileName: 'Primary', modelId: 'gemini-3.8-flash', protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com', capabilities: {} }),
  ModelProfileSchema.parse({ id: 'asr', profileName: 'ASR', modelId: 'whisper-large-v3-turbo', protocol: 'openai_compatible', baseUrl: 'https://api.groq.com/openai/v1', capabilities: {} }),
];

function useSettings(extra: Record<string, unknown>, roleEnabled: boolean) {
  const values: Record<string, unknown> = {
    'wl:settings': { defaultModelProfileId: 'primary', asrDefaults: { mode: 'reuse_profile', ...extra } },
    'wl:modelRoles': { asr: 'asr' },
    'wl:modelRolesEnabled': roleEnabled,
    'wl:modelProfiles': models,
  };
  vi.stubGlobal('chrome', { storage: { local: { get: async (key: string) => ({ [key]: values[key] }) } } });
}

afterEach(() => vi.unstubAllGlobals());

it('chooses the actual model of the enabled ASR role or the default primary connection', async () => {
  useSettings({}, false);
  expect((await resolveAsrDefaults()).source).toEqual({ kind: 'profile', profileId: 'primary', modelId: 'gemini-3.8-flash' });
  useSettings({}, true);
  expect((await resolveAsrDefaults()).source).toEqual({ kind: 'profile', profileId: 'asr', modelId: 'whisper-large-v3-turbo' });
});

it('honors an explicit profile and an explicitly saved custom ASR model override', async () => {
  useSettings({ profileId: 'primary', modelId: 'custom-voice-model' }, true);
  expect((await resolveAsrDefaults()).source).toEqual({ kind: 'profile', profileId: 'primary', modelId: 'custom-voice-model' });
});
