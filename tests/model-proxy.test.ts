import { describe, expect, it, vi } from 'vitest';
import {
  createModelProxy,
  type ModelProxyProfile,
} from '../src/background/modelProxy';
import type { KeyValueStorage } from '../src/storage/kvStorage';
import { ModelProfileSchema } from '../src/types/schema';

class MemoryStorage implements KeyValueStorage {
  values = new Map<string, unknown>();
  async get<T>(key: string) { return this.values.get(key) as T | undefined; }
  async set<T>(key: string, value: T) { this.values.set(key, value); }
  async remove(key: string) { this.values.delete(key); }
}

const profile: ModelProxyProfile = {
  id: 'profile-1',
  profileName: 'fixture',
  protocol: 'openai_compatible',
  baseUrl: 'https://models.example.test/v1',
  modelId: 'fixture-model',
  apiKey: 'secret-key',
  customHeaders: { 'X-Tenant': 'tenant-a' },
  extraBody: { thinking: { type: 'enabled' } },
  capabilities: {
    supportsNativeVideo: 'none',
    supportsMixedVideoAndImage: false,
    supportsMultiImage: true,
    maxImagesPerTurn: 4,
    supportsNativeAudio: false,
    supportsStructuredOutput: 'json_object',
    supportsToolCalling: false,
    maxPayloadMB: 20,
  },
  builtIn: false,
};

function response(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

describe('background model proxy', () => {
  it.each([
    ['default', undefined], ['off', 'none'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'],
  ] as const)('applies %s for OpenAI GPT-5.4 completions and connectivity probes', async (thinkingDepth, effort) => {
    const configured = ModelProfileSchema.parse({
      ...profile, protocol: 'openai_native', modelId: 'gpt-5.4', thinkingDepth,
      extraBody: { max_completion_tokens: 128, temperature: 0.4, reasoning_effort: 'high', thinking: { type: 'enabled' } },
    });
    const fetchImpl = vi.fn().mockImplementation(async () =>
      response({ choices: [{ message: { content: 'ok' } }] }),
    );
    const proxy = createModelProxy({ hasPermission: async () => true, profiles: async () => [configured], fetchImpl });
    expect(configured.thinkingDepth).toBe(thinkingDepth);

    await proxy.streamCompletion(configured.id, { messages: [] });
    expect(await proxy.probeDraft(configured)).toMatchObject({ ok: true, tested: ['text'] });
    const streamBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(streamBody.max_completion_tokens).toBe(128);
    if (thinkingDepth === 'default' || thinkingDepth === 'off') expect(streamBody.temperature).toBe(0.4);
    else expect(streamBody).not.toHaveProperty('temperature');
    expect(streamBody).not.toHaveProperty('thinking');
    if (effort === undefined) expect(streamBody).not.toHaveProperty('reasoning_effort');
    else expect(streamBody.reasoning_effort).toBe(effort);

    // Probe skips thinking expansion and uses lightweight 64 token cap
    const probeBody = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body));
    expect(probeBody.max_completion_tokens).toBe(64);
    expect(probeBody).not.toHaveProperty('reasoning_effort');
    expect(probeBody).not.toHaveProperty('thinking');
  });

  it('preserves Gemini nested generation options and applies the selected thinking level', async () => {
    const configured = ModelProfileSchema.parse({
      ...profile, protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com',
      modelId: 'gemini-3.8-flash', thinkingDepth: 'medium',
      extraBody: { generationConfig: { temperature: 0.4, thinkingConfig: { thinkingBudget: 32, includeThoughts: true } } },
    });
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion(configured, {
      contents: [], generationConfig: { maxOutputTokens: 128, thinkingConfig: { thinkingLevel: 'HIGH' } },
    });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      contents: [], generationConfig: {
        temperature: 0.4, maxOutputTokens: 128, thinkingConfig: { includeThoughts: true, thinkingLevel: 'MEDIUM' },
      },
    });
  });

  it.each([['off', undefined], ['low', 'low'], ['medium', 'high'], ['high', 'max']] as const)(
    'maps %s for GLM-5.4 to documented effort values without disabling official thinking',
    async (thinkingDepth, expected) => {
      const configured = ModelProfileSchema.parse({
        ...profile, modelId: 'glm-5.4', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', thinkingDepth,
      });
      const fetchImpl = vi.fn().mockResolvedValue(response({}));
      const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
      await proxy.requestCompletion(configured, { messages: [] });
      const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
      if (expected) expect(body).toMatchObject({ reasoning_effort: expected, thinking: { type: 'enabled' } });
      else expect(body).not.toHaveProperty('thinking');
    },
  );

  it('retains the Off request for a configured compatible GLM-5.4 gateway', async () => {
    const configured = ModelProfileSchema.parse({
      ...profile, modelId: 'glm-5.4', baseUrl: 'https://gateway.example.test/v1', thinkingDepth: 'off',
    });
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion(configured, { messages: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      model: 'glm-5.4', messages: [], thinking: { type: 'disabled' }, max_tokens: 16_384,
    });
  });

  it('resets the GLM level without dropping its independent history preference', async () => {
    const configured = ModelProfileSchema.parse({
      ...profile, modelId: 'glm-5.4', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', thinkingDepth: 'default',
      extraBody: { thinking: { type: 'disabled', clear_thinking: false }, reasoning_effort: 'max' },
    });
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion(configured, { messages: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      model: 'glm-5.4', messages: [], thinking: { clear_thinking: false }, max_tokens: 16_384,
    });
  });

  it('omits unsupported thinking parameters for a non-reasoning model', async () => {
    const configured = ModelProfileSchema.parse({
      ...profile, modelId: 'gpt-4o', protocol: 'openai_native', baseUrl: 'https://api.openai.com/v1', thinkingDepth: 'high',
    });
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion(configured, { messages: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({ model: 'gpt-4o', messages: [], max_tokens: 16_384 });
  });

  it.each([
    { modelId: 'grok-4.7', protocol: 'xai_grok', thinkingDepth: 'medium', baseUrl: 'https://api.x.ai/v1', effort: 'medium' },
    { modelId: 'deepseek-v4-pro', protocol: 'openai_compatible', thinkingDepth: 'high', baseUrl: 'https://api.deepseek.com/v1', effort: 'max' },
    { modelId: 'qwen3:8b', protocol: 'openai_compatible', thinkingDepth: 'off', baseUrl: 'http://localhost:11434/v1', effort: 'none' },
    { modelId: 'qwen2.5vl', protocol: 'openai_compatible', thinkingDepth: 'high', baseUrl: 'http://localhost:11434/v1', effort: undefined },
  ])('uses the available parameter for $modelId', async ({ effort, ...configuration }) => {
    const configured = ModelProfileSchema.parse({ ...profile, ...configuration, extraBody: {} });
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion(configured, { messages: [] });
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body.reasoning_effort).toBe(effort);
    expect(body).not.toHaveProperty('thinking');
  });

  it.each(['default', 'high'] as const)('preserves explicit gateway parameters when %s has no documented mapping', async (thinkingDepth) => {
    const configured = ModelProfileSchema.parse({
      ...profile, modelId: 'glm-5.4', thinkingDepth,
      extraBody: { reasoning_effort: 'custom-depth', thinking: { type: 'enabled' } },
    });
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion(configured, { messages: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject(configured.extraBody);
  });

  it('validates new saved values and keeps old connections without a stored depth readable', () => {
    expect(ModelProfileSchema.safeParse({ ...profile, thinkingDepth: 'xhigh' }).success).toBe(false);
    expect(ModelProfileSchema.parse(profile).thinkingDepth).toBeUndefined();
  });

  it('lists models through the minimum authorized origin and never returns the key', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ data: [{ id: 'a' }, { id: 'b' }] }));
    const proxy = createModelProxy({
      profiles: async () => [profile],
      hasPermission: async (origin) => origin === 'https://models.example.test/*',
      fetchImpl,
    });

    const result = await proxy.listModels('profile-1');
    expect(result).toEqual({ models: ['a', 'b'] });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://models.example.test/v1/models',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(JSON.stringify(result)).not.toContain('secret-key');
  });

  it('returns profile summaries without keys and persists profile writes in Background', async () => {
    const storage = new MemoryStorage();
    await storage.set('wl:modelProfiles', [profile]);
    const proxy = createModelProxy({
      profiles: async () => await storage.get<ModelProxyProfile[]>('wl:modelProfiles') ?? [],
      hasPermission: async () => true,
      fetchImpl: vi.fn(),
      storage,
    });
    const summaries = await proxy.listProfiles();
    expect(summaries).toMatchObject([{ id: 'profile-1', hasKey: true, profileName: 'fixture' }]);
    expect(JSON.stringify(summaries)).not.toContain('secret-key');

    const saved = await proxy.saveProfile({ ...profile, profileName: 'Updated fixture' });
    expect(saved).toMatchObject({ id: 'profile-1', hasKey: true, profileName: 'Updated fixture' });
    expect(JSON.stringify(saved)).not.toContain('secret-key');
    expect((await storage.get<ModelProxyProfile[]>('wl:modelProfiles'))?.[0]?.apiKey).toBe('secret-key');
  });


  it('masks credential headers in profile summaries and retains them only for the same origin', async () => {
    const storage = new MemoryStorage();
    const secretProfile: ModelProxyProfile = {
      ...profile,
      customHeaders: {
        'X-Tenant': 'tenant-a',
        Authorization: 'Bearer top-secret-token',
        'X-Token': 'secret-token-value',
      },
    };
    await storage.set('wl:modelProfiles', [secretProfile]);
    const proxy = createModelProxy({
      profiles: async () => await storage.get<ModelProxyProfile[]>('wl:modelProfiles') ?? [],
      hasPermission: async () => true,
      fetchImpl: vi.fn(),
      storage,
    });

    const [summary] = await proxy.listProfiles();
    expect(summary?.customHeaders).toEqual({
      'X-Tenant': 'tenant-a',
      Authorization: '••••••••',
      'X-Token': '••••••••',
    });
    expect(JSON.stringify(summary)).not.toContain('top-secret-token');
    expect(JSON.stringify(summary)).not.toContain('secret-token-value');

    await proxy.saveProfile({ ...summary, profileName: 'Same origin edit' });
    let [saved] = (await storage.get<ModelProxyProfile[]>('wl:modelProfiles')) ?? [];
    expect(saved?.customHeaders).toEqual(secretProfile.customHeaders);

    await proxy.saveProfile({
      ...summary,
      profileName: 'Changed origin',
      baseUrl: 'https://other.example.test/v1',
    });
    [saved] = (await storage.get<ModelProxyProfile[]>('wl:modelProfiles')) ?? [];
    expect(saved?.customHeaders).toEqual({ 'X-Tenant': 'tenant-a' });
    expect(saved?.apiKey).toBeUndefined();
  });
  it('merges custom headers and extra body for a connectivity probe', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ data: [{ id: 'fixture-model' }] }))
      .mockResolvedValueOnce(response({ choices: [{ message: { content: 'ok' } }] }));
    const proxy = createModelProxy({ profiles: async () => [profile], hasPermission: async () => true, fetchImpl });

    const result = await proxy.probe('profile-1');
    expect(result.ok).toBe(true);
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get('X-Tenant')).toBe('tenant-a');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer secret-key');
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: 'fixture-model',
      max_tokens: 64,
    });
    expect(JSON.parse(String(init.body))).not.toHaveProperty('thinking');
    expect((init as RequestInit).credentials).toBe('omit');
    expect((init as RequestInit).redirect).toBe('error');
  });

  it('supports capability overrides and role assignments without exposing profile secrets', async () => {
    const storage = new MemoryStorage();
    await storage.set('wl:modelProfiles', [profile]);
    const proxy = createModelProxy({ profiles: async () => [profile], hasPermission: async () => true, fetchImpl: vi.fn(), storage });
    const updated = await proxy.updateCapabilities('profile-1', { maxImagesPerTurn: 9 });
    expect(updated.capabilities.maxImagesPerTurn).toBe(9);
    const assigned = await proxy.assignRole('vision', 'profile-1');
    expect(assigned).toEqual({ role: 'vision', profileId: 'profile-1' });
  });

  it('rejects a model request before fetch when origin permission is missing', async () => {
    const fetchImpl = vi.fn();
    const proxy = createModelProxy({ profiles: async () => [profile], hasPermission: async () => false, fetchImpl });
    await expect(proxy.listModels('profile-1')).rejects.toThrow(/授权/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('lets request fields override profile extra body and omits model for Gemini', async () => {
    const gemini = { ...profile, protocol: 'google_gemini' as const, baseUrl: 'https://generativelanguage.googleapis.com', extraBody: { model: 'wrong', temperature: 0.2 } };
    const fetchImpl = vi.fn().mockResolvedValue(response({ candidates: [] }));
    const proxy = createModelProxy({ profiles: async () => [gemini], hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion(gemini, { contents: [], temperature: 0.8 });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(':generateContent');
    expect(JSON.parse(String(init.body))).toEqual({ temperature: 0.8, contents: [], generationConfig: { maxOutputTokens: 16_384 } });
  });

  it('accepts only supported completion deadlines and uses a separate 20 second discovery deadline', async () => {
    expect(ModelProfileSchema.parse(profile).timeoutMs).toBeUndefined();
    for (const timeoutMs of [15_000, 300_000]) {
      expect(ModelProfileSchema.parse({ ...profile, timeoutMs }).timeoutMs).toBe(timeoutMs);
    }
    for (const timeoutMs of [14_999, 300_001, 15_000.5]) {
      expect(ModelProfileSchema.safeParse({ ...profile, timeoutMs }).success).toBe(false);
    }

    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
    try {
      const fetchImpl = vi.fn(() => Promise.resolve(response({})));
      const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
      await proxy.listModels(profile);
      await proxy.probe({ ...profile, timeoutMs: 300_000 });
      await proxy.requestCompletion(profile, {});
      await proxy.requestCompletion({ ...profile, timeoutMs: 15_000 }, {});
      expect(timeout.mock.calls).toEqual([[20_000], [20_000], [180_000], [15_000]]);
    } finally {
      timeout.mockRestore();
    }
  });

  it.each([
    [401, { error: { message: 'invalid secret-key and custom-secret for someone@example.test' } }, /密钥.*无效/, /invalid/],
    [404, { message: 'model unavailable at https://example.test/?access_token=query-secret' }, /模型 ID.*路径/, /model unavailable/],
    [413, { detail: 'Payload exceeds provider limit' }, /关键帧/, /Payload exceeds/],
    [429, 'quota exceeded', /限流.*余额/, /quota exceeded/],
  ] as const)('maps HTTP %s and discloses only sanitized provider details', async (status, raw, hint, detail) => {
    const errorResponse = typeof raw === 'string' ? new Response(raw, { status }) : response(raw, { status });
    const proxy = createModelProxy({
      profiles: async () => [{
        ...profile,
        customHeaders: { 'X-Tenant': 'tenant-a', 'X-Token': 'custom-secret' },
      }],
      hasPermission: async () => true,
      fetchImpl: vi.fn().mockResolvedValue(errorResponse),
    });
    const result = await proxy.probe({
      ...profile,
      customHeaders: { 'X-Tenant': 'tenant-a', 'X-Token': 'custom-secret' },
    });
    expect(result).toMatchObject({ ok: false, status, error: expect.stringMatching(hint) });
    expect(result.error).toMatch(detail);
    expect(result.error).not.toMatch(/secret-key|tenant-a|custom-secret|query-secret|someone@example\.test/);
  });

  it('keeps tool requests free of response formatting injected by extra body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion({
      ...profile,
      extraBody: { model: 'wrong-model', response_format: { type: 'json_schema' }, stream: true, temperature: 0.4 },
    }, { messages: [], tools: [], tool_choice: 'auto' });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1].body))).toEqual({
      temperature: 0.4, model: 'fixture-model', messages: [], tools: [], tool_choice: 'auto', max_tokens: 16_384,
    });
  });

  it('uses a generic message for an empty error response and bounds plain text without exposing URL tokens', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response('quota: https://example.test/?token=smallvalue&key=another-value ' + 'z'.repeat(32_768), { status: 503 }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await expect(proxy.requestCompletion(profile, {})).rejects.toThrow('模型端点请求失败（HTTP 502）');
    const result = await proxy.probe(profile);
    expect(result.error).toContain('quota');
    expect(result.error?.length).toBeLessThan(640);
    expect(result.error).not.toMatch(/smallvalue|another-value/);
  });

  it('preserves Gemini thinking options while dropping configured output formatting from tool calls', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.streamCompletion({
      ...profile,
      protocol: 'google_gemini',
      extraBody: {
        generationConfig: { responseMimeType: 'application/json', thinkingConfig: { includeThoughts: true } },
        toolConfig: { functionCallingConfig: { mode: 'NONE' } },
      },
    }, { contents: [], tools: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1].body))).toEqual({
      contents: [], tools: [], generationConfig: { thinkingConfig: { includeThoughts: true }, maxOutputTokens: 16_384 },
    });
  });

  it.each(['openai_compatible', 'google_gemini'] as const)('opens the %s SSE response and forwards cancel', async (protocol) => {
    const controller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const upstream = new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal ?? undefined;
      return upstream;
    });
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    const body = protocol === 'google_gemini' ? { contents: [] } : { messages: [] };
    expect(await proxy.streamCompletion({ ...profile, protocol }, body, { signal: controller.signal })).toBe(upstream);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(protocol === 'google_gemini'
      ? 'https://models.example.test/v1/models/fixture-model:streamGenerateContent?alt=sse'
      : 'https://models.example.test/v1/chat/completions');
    expect(JSON.parse(String(init?.body))).toMatchObject(protocol === 'google_gemini' ? body : { ...body, stream: true });
    if (protocol === 'google_gemini') expect(JSON.parse(String(init?.body))).not.toHaveProperty('stream');
    expect(requestSignal?.aborted).toBe(false);
    controller.abort();
    expect(requestSignal?.aborted).toBe(true);
  });

  it('forwards completion aborts to fetch and preserves the abort reason', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        controller.abort(new DOMException('cancelled', 'AbortError'));
        if (!signal?.aborted) reject(new Error('caller signal was not forwarded'));
      });
    });
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await expect(proxy.requestCompletion(profile, {}, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports a timeout when the response body is still pending', async () => {
    const timeoutController = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeoutController.signal);
    try {
      const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({
        start(stream) {
          init?.signal?.addEventListener('abort', () => stream.error(init.signal?.reason), { once: true });
          queueMicrotask(() => timeoutController.abort(new DOMException('expired', 'TimeoutError')));
        },
      })));
      const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
      await expect(proxy.requestCompletion(profile, {})).rejects.toThrow(/超时/);
    } finally {
      timeout.mockRestore();
    }
  });

  it('reports a provider gateway returning HTML instead of declaring a successful probe', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('<html>proxy login</html>'));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    const result = await proxy.probe(profile);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/JSON/) });
  });

  it('reports an interrupted response body as a network failure', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.error(new Error('transport failed: secret-key'));
      },
    })));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await expect(proxy.requestCompletion(profile, {})).rejects.toThrow('读取模型服务响应失败，请检查网络后重试');
  });

  it('injects the default 16384 output tokens for chat completions and 64 tokens for lightweight probes', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ choices: [{ message: { content: 'ok' } }] }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl, profiles: async () => [profile] });
    await proxy.requestCompletion(profile, { messages: [] });
    await proxy.streamCompletion(profile, { messages: [] });
    await proxy.probeDraft(profile);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens).toBe(16_384);
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)).max_tokens).toBe(16_384);
    expect(JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body)).max_tokens).toBe(64);
  });

  it('maps OpenAI reasoning models to max_completion_tokens and never sends both keys', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    for (const [modelId, protocol] of [['gpt-5.4', 'openai_native'], ['o3-mini', 'openai_compatible'], ['o4-mini', 'openai_compatible'], ['gpt-5', 'openai_compatible']] as const) {
      const configured = ModelProfileSchema.parse({
        ...profile, protocol, modelId, baseUrl: 'https://api.openai.com/v1', extraBody: {},
        capabilities: { ...profile.capabilities, maxOutputTokens: 8192 },
      });
      await proxy.requestCompletion(configured, { messages: [] });
      const body = JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body));
      expect(body.max_completion_tokens).toBe(8192);
      expect(body).not.toHaveProperty('max_tokens');
    }
  });

  it('maps Gemini output tokens into generationConfig.maxOutputTokens', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    const configured = ModelProfileSchema.parse({
      ...profile, protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com', extraBody: {},
      capabilities: { ...profile.capabilities, maxOutputTokens: 8192 },
    });
    await proxy.requestCompletion(configured, { contents: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({ contents: [], generationConfig: { maxOutputTokens: 8192 } });
  });

  it('lets explicit extra body and caller-supplied limits override the default output tokens', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => response({}));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await proxy.requestCompletion({ ...profile, extraBody: { max_tokens: 4096 } }, { messages: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens).toBe(4096);
    await proxy.requestCompletion({ ...profile, extraBody: { max_completion_tokens: 2048 } }, { messages: [] });
    const reasoning = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body));
    expect(reasoning.max_completion_tokens).toBe(2048);
    expect(reasoning).not.toHaveProperty('max_tokens');
    await proxy.requestCompletion(profile, { messages: [], max_tokens: 1024 });
    expect(JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body)).max_tokens).toBe(1024);
    const gemini = ModelProfileSchema.parse({ ...profile, protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com', extraBody: { generationConfig: { maxOutputTokens: 2048 } } });
    await proxy.requestCompletion(gemini, { contents: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[3]?.[1]?.body)).generationConfig.maxOutputTokens).toBe(2048);
  });

  it('retries once with a lower limit when the endpoint rejects the requested output tokens', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ error: { message: 'max_tokens must be less than or equal to 8192 for this model' } }, { status: 400 }))
      .mockResolvedValueOnce(response({ choices: [{ message: { content: 'ok' } }] }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await expect(proxy.requestCompletion(profile, { messages: [] })).resolves.toMatchObject({ choices: expect.any(Array) });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens).toBe(16_384);
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)).max_tokens).toBe(8192);
  });

  it('falls back to 4096 when the lower limit is still rejected and then surfaces the error', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ error: { message: 'max_tokens: Invalid value: 16384, maximum allowed is 8192' } }, { status: 400 }))
      .mockResolvedValueOnce(response({ error: { message: 'max_tokens must not exceed 4096' } }, { status: 400 }))
      .mockResolvedValueOnce(response({ error: { message: 'max_tokens must not exceed 4096' } }, { status: 400 }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await expect(proxy.requestCompletion(profile, { messages: [] })).rejects.toThrow(/HTTP 400/);
    expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).max_tokens)).toEqual([16_384, 8192, 4096]);
  });

  it('maps Gemini token-limit rejections and uses maxOutputTokens while degrading', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ error: { code: 400, message: 'maxOutputTokens cannot be greater than 8192' } }, { status: 400 }))
      .mockResolvedValueOnce(response({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    const configured = ModelProfileSchema.parse({ ...profile, protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com', extraBody: {} });
    await proxy.requestCompletion(configured, { contents: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)).generationConfig.maxOutputTokens).toBe(8192);
  });

  it('does not retry an unrelated 400 error', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({ error: { message: 'invalid model' } }, { status: 400 }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await expect(proxy.requestCompletion(profile, { messages: [] })).rejects.toThrow(/HTTP 400/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not override a user-supplied token limit when the endpoint rejects it', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({ error: { message: 'max_tokens must be less than or equal to 8192' } }, { status: 400 }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
    await expect(proxy.requestCompletion({ ...profile, extraBody: { max_tokens: 32_000 } }, { messages: [] })).rejects.toThrow(/HTTP 400/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('avoids duplicate /chat/completions suffix, accepts reasoning_content in probe, and caches 422 token limit downgrade', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ choices: [{ message: { content: '', reasoning_content: 'pong' } }] }))
      .mockResolvedValueOnce(response({ error: { message: 'max_tokens 超出范围上限' } }, { status: 422 }))
      .mockResolvedValueOnce(response({ choices: [{ message: { content: 'ok-1' } }] }))
      .mockResolvedValueOnce(response({ choices: [{ message: { content: 'ok-2' } }] }));
    const directUrlProfile = ModelProfileSchema.parse({
      ...profile,
      id: 'cached-limit-profile',
      baseUrl: 'https://models.example.test/v1/chat/completions/',
      extraBody: {},
    });
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl, profiles: async () => [directUrlProfile] });

    expect(await proxy.probeDraft(directUrlProfile)).toMatchObject({ ok: true, tested: ['text'] });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://models.example.test/v1/chat/completions');

    await proxy.requestCompletion(directUrlProfile, { messages: [] });
    await proxy.requestCompletion(directUrlProfile, { messages: [] });
    // Call 1 (16384 -> 422), Call 2 (8192 -> 200 & cached), Call 3 (directly 8192!)
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)).max_tokens).toBe(16_384);
    expect(JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body)).max_tokens).toBe(8192);
    expect(JSON.parse(String(fetchImpl.mock.calls[3]?.[1]?.body)).max_tokens).toBe(8192);
  });

  it('maps thinking parameters for qwen3 DashScope/SiliconFlow, OpenRouter, and vendor-prefixed models', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => response({ choices: [{ message: { content: 'ok' } }] }));
    const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });

    const qwen = ModelProfileSchema.parse({
      ...profile,
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      modelId: 'qwen3-vl-plus',
      thinkingDepth: 'high',
      extraBody: {},
    });
    await proxy.requestCompletion(qwen, { messages: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ enable_thinking: true });

    const openRouter = ModelProfileSchema.parse({
      ...profile,
      baseUrl: 'https://openrouter.ai/api/v1',
      modelId: 'openai/o3',
      thinkingDepth: 'medium',
      extraBody: {},
    });
    await proxy.requestCompletion(openRouter, { messages: [] });
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toMatchObject({ reasoning: { effort: 'medium' } });
  });

  it('attaches parsed retryAfterMs to ModelEndpointError on HTTP 429 and strips unsupported stream_options automatically', async () => {
    const fetch429 = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '7' },
      }),
    );
    const proxy429 = createModelProxy({ hasPermission: async () => true, fetchImpl: fetch429 });
    await expect(proxy429.requestCompletion(profile, { messages: [] })).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 7_000,
    });

    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchStream = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      seenBodies.push(body);
      if (body.stream_options) {
        return new Response(
          JSON.stringify({ error: { message: 'Unknown parameter: stream_options' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('data: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const proxyStream = createModelProxy({ hasPermission: async () => true, fetchImpl: fetchStream });
    await proxyStream.streamCompletion(profile, { messages: [] });
    await proxyStream.streamCompletion(profile, { messages: [] });
    expect(seenBodies[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(seenBodies[1]).not.toHaveProperty('stream_options');
    // Cached per profile: second call skips stream_options immediately!
    expect(seenBodies).toHaveLength(3);
    expect(seenBodies[2]).not.toHaveProperty('stream_options');
  });

  it('clears the header timeout once streamCompletion receives headers so active streams are never killed mid-flight', async () => {
    vi.useFakeTimers();
    try {
      let receivedSignal: AbortSignal | undefined;
      const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        receivedSignal = init?.signal ?? undefined;
        return new Response('data: [DONE]\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      });
      const proxy = createModelProxy({ hasPermission: async () => true, fetchImpl });
      await proxy.streamCompletion({ ...profile, timeoutMs: 15_000 }, { messages: [] });
      // Advance well past 15s header timeout -> stream signal must NOT have been aborted!
      await vi.advanceTimersByTimeAsync(30_000);
      expect(receivedSignal?.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
