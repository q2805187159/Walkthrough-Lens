import { describe, expect, it } from 'vitest';
import { ASR_PRESETS } from '../src/asr/presets';
import { transcribeCloud } from '../src/asr/cloud';
import { getSettings, selectModelProfileId, updateSettings } from '../src/storage/settings';
import type { KeyValueStorage } from '../src/storage/kvStorage';

class MemoryStorage implements KeyValueStorage {
  store = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.store.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.store.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.store.delete(key);
  }
}

describe('recording preferences', () => {
  it('loads the defaults with no persisted preferences', async () => {
    expect(await getSettings(new MemoryStorage())).toEqual({
      defaultOutputTemplateId: 'builtin:auto-smart',
      countdownEnabled: true,
      liveCaptionEnabled: true,
      autoOpenSidePanelOnFinish: true,
      autoProcessOnFinish: 'prompt_first',
      privacyRedactionEnabled: true,
      retentionDays: 7,
      theme: 'system',
      asrDefaults: {
        mode: 'local_whisper',
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'whisper-1',
      },
      agentRetry: {
        enabled: true,
        maxRetries: 5,
        baseDelayMs: 1_500,
        maxDelayMs: 30_000,
        streamIdleTimeoutMs: 60_000,
      },
      contextConfig: {
        autoCompactEnabled: true,
        autoCompactThresholdRatio: 0.78,
        keepRecentTokens: 12_000,
        pruneOldToolOutputs: true,
        keepImageTurns: 1,
        maxAgentTurns: 20,
      },
    });
  });

  it('prefers the current privacy preference over the legacy value', async () => {
    const storage = new MemoryStorage();
    await storage.set('wl:privacyRedactionEnabled', false);
    await storage.set('wl:settings', { privacyRedactionEnabled: true });
    expect((await getSettings(storage)).privacyRedactionEnabled).toBe(true);
  });

  it('retains old privacy and ASR preferences when unrelated fields change', async () => {
    const storage = new MemoryStorage();
    await storage.set('wl:privacyRedactionEnabled', false);
    await storage.set('wl:settings', {
      asrDefaults: { mode: 'local_whisper', preset: 'gemini', modelId: 'gemini-proxy' },
    });
    await updateSettings({ theme: 'dark' }, storage);
    expect(await getSettings(storage)).toMatchObject({
      privacyRedactionEnabled: false,
      theme: 'dark',
      asrDefaults: { mode: 'local_whisper', preset: 'gemini', modelId: 'gemini-proxy' },
    });
    await updateSettings({ privacyRedactionEnabled: true }, storage);
    expect((await getSettings(storage)).privacyRedactionEnabled).toBe(true);
  });

  it('preserves all fields from simultaneous updates', async () => {
    const storage = new MemoryStorage();
    await Promise.all([
      updateSettings({ countdownEnabled: false }, storage),
      updateSettings({ preferredMicDeviceId: 'test-mic' }, storage),
      updateSettings({ asrDefaults: { profileId: 'asr-profile' } }, storage),
    ]);
    expect(await getSettings(storage)).toMatchObject({
      countdownEnabled: false,
      preferredMicDeviceId: 'test-mic',
      asrDefaults: { profileId: 'asr-profile', modelId: 'whisper-1' },
    });
  });

  it('ignores malformed individual stored fields and rejects invalid updates', async () => {
    const storage = new MemoryStorage();
    await storage.set('wl:settings', {
      retentionDays: 'forever',
      preferredMicDeviceId: 'saved-mic',
      asrDefaults: { mode: 'local_whisper', modelId: 'my-finetune', preset: 'invalid' },
    });
    expect(await getSettings(storage)).toMatchObject({
      retentionDays: 7,
      preferredMicDeviceId: 'saved-mic',
      asrDefaults: { mode: 'local_whisper', modelId: 'my-finetune', preset: 'openai' },
    });
    await expect(updateSettings({ retentionDays: 0 }, storage)).rejects.toThrow();
    expect((await getSettings(storage)).retentionDays).toBe(7);
  });
});

describe('workbench model selection', () => {
  const profiles = [
    { id: 'builtin:model', builtIn: true },
    { id: 'preset-first', builtIn: false },
    { id: 'preset-second', builtIn: false },
  ];

  it('chooses a configured model and preserves a current explicit choice', () => {
    expect(selectModelProfileId(profiles, 'preset-second')).toBe('preset-second');
    expect(selectModelProfileId(profiles, 'preset-second', 'preset-first')).toBe('preset-first');
    expect(selectModelProfileId(profiles, 'deleted', 'deleted')).toBe('preset-first');
    expect(selectModelProfileId(profiles.filter(({ builtIn }) => builtIn))).toBe('');
  });
});

describe('ASR presets', () => {
  it('uses the provider-specific model IDs and request protocols', () => {
    expect(ASR_PRESETS).toMatchObject({
      openai: { modelId: 'whisper-1', protocol: 'openai_compatible' },
      groq: { modelId: 'whisper-large-v3-turbo', protocol: 'openai_compatible' },
      zhipu: { modelId: 'glm-asr-2512', protocol: 'openai_compatible' },
      gemini: { modelId: 'gemini-3.5-flash-lite', protocol: 'google_gemini' },
    });
  });

  it.each(Object.entries(ASR_PRESETS))('uses the live %s preset endpoint and model', async (_name, preset) => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    await transcribeCloud(
      { ...preset, apiKey: 'preset-key' },
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 1000,
      },
      {
        fetch: async (input, init) => {
          requestUrl = String(input);
          requestInit = init;
          return new Response(JSON.stringify(
            preset.protocol === 'google_gemini'
              ? { candidates: [{ content: { parts: [{ text: '已完成' }] } }] }
              : { text: '已完成' },
          ), { status: 200, headers: { 'Content-Type': 'application/json' } });
        },
      },
    );
    if (preset.protocol === 'google_gemini') {
      expect(requestUrl).toBe(
        `https://generativelanguage.googleapis.com/v1beta/models/${preset.modelId}:generateContent`,
      );
    } else {
      expect(requestUrl).toBe(`${preset.baseUrl}/audio/transcriptions`);
      expect((requestInit?.body as FormData).get('model')).toBe(preset.modelId);
    }
  });
});
