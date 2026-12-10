import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ASR_PRESETS, defaultReuseAsrModelId } from '../src/asr/presets';
import { transcribeCloud } from '../src/asr/cloud';
import { createSettingsAsrTest } from '../src/background/settingsAsr';
import { getLocalWhisperCacheStatus, markLocalWhisperCacheReady } from '../src/asr/localWhisper';

const audioData = readFileSync(new URL('../entrypoints/options/assets/asr-test.wav', import.meta.url)).toString('base64');
const source = { kind: 'independent', protocol: 'openai_compatible', baseUrl: 'https://example.test/v1', modelId: 'whisper-1', apiKey: 'asr-private-test-key' } as const;

describe('settings ASR connectivity test', () => {
  it('sends WAV through the known provider protocol only with origin permission', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ text: 'test phrase' })));
    const allowed = createSettingsAsrTest({ hasPermission: async () => true, fetch });
    expect(await allowed({ source, audioData, mimeType: 'audio/wav' })).toMatchObject({ ok: true, transcript: 'test phrase' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('https://example.test/v1/audio/transcriptions');
    expect(fetch.mock.calls[0]?.[1]?.body).toBeInstanceOf(FormData);
    const blocked = createSettingsAsrTest({ hasPermission: async () => false, fetch });
    expect(await blocked({ source, audioData, mimeType: 'audio/wav' })).toMatchObject({ ok: false, error: expect.stringContaining('授权') });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid audio data without calling a provider', async () => {
    const fetch = vi.fn();
    const test = createSettingsAsrTest({ hasPermission: async () => true, fetch });
    expect(await test({ source, audioData: btoa('not a wave'), mimeType: 'audio/wav' })).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('exposes siliconflow and dashscope ASR presets and picks whisper-1 for reused OpenAI-compatible chat profiles', () => {
    expect(ASR_PRESETS).toMatchObject({
      siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', protocol: 'openai_compatible' },
      dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', protocol: 'openai_compatible' },
    });
    expect(defaultReuseAsrModelId({ protocol: 'openai_compatible', modelId: 'gpt-4o' })).toBe('whisper-1');
    expect(defaultReuseAsrModelId({ protocol: 'openai_compatible', modelId: 'glm-4.6v' })).toBe('whisper-1');
    expect(defaultReuseAsrModelId({ protocol: 'openai_compatible', modelId: 'glm-asr-2512' })).toBe('glm-asr-2512');
    expect(defaultReuseAsrModelId({ protocol: 'google_gemini', modelId: 'gemini-3.8-flash' })).toBe('gemini-3.8-flash');
  });

  it('surfaces sanitized upstream error.message (<=200 chars) without leaking API keys', async () => {
    const longDetail = `Model not found for key asr-private-test-key and Bearer secret_tok_1234567890 ${'x'.repeat(240)}`;
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: longDetail } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    }));
    await expect(
      transcribeCloud(
        { protocol: 'openai_compatible', baseUrl: 'https://example.test/v1', modelId: 'bad-model', apiKey: 'asr-private-test-key' },
        { sessionId: '0190a5e6-0000-7000-8000-000000000001', audio: new Blob(['audio'], { type: 'audio/webm' }), durationMs: 1000 },
        { fetch, retryDelaysMs: [] },
      ),
    ).rejects.toThrow(/HTTP 404.*Model not found/);

    const runner = createSettingsAsrTest({ hasPermission: async () => true, fetch });
    const res = await runner({ source, audioData, mimeType: 'audio/wav' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('HTTP 404');
    expect(res.error).toContain('Model not found');
    expect(res.error).not.toContain('asr-private-test-key');
    expect(res.error).not.toContain('secret_tok_1234567890');
    expect((res.error ?? '').length).toBeLessThanOrEqual(240);
  });
});

it('distinguishes missing, partial and fully initialized Whisper caches', async () => {
  const contents = new Map<string, Response>();
  const store = {
    has: vi.fn(async () => false),
    match: async (request: RequestInfo | URL) => contents.get(String(request))?.clone(),
  };
  const writer = { open: async () => ({ put: async (request: RequestInfo | URL, response: Response) => { contents.set(String(request), response); } }) };
  expect(await getLocalWhisperCacheStatus(store)).toEqual({ ok: true, present: false, ready: false });
  store.has.mockResolvedValue(true);
  expect(await getLocalWhisperCacheStatus(store)).toEqual({ ok: true, present: true, ready: false });
  await markLocalWhisperCacheReady(writer);
  expect(await getLocalWhisperCacheStatus(store)).toEqual({ ok: true, present: true, ready: true });
});
