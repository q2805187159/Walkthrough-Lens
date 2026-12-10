import { expect, it, vi } from 'vitest';
import { createModelProxy } from '../src/background/modelProxy';
import { ModelProfileSchema } from '../src/types/schema';

const old = ModelProfileSchema.parse({
  id: 'saved-profile', profileName: 'Saved', baseUrl: 'http://127.0.0.1:1234/v1',
  protocol: 'openai_compatible', modelId: 'model', apiKey: 'saved-key',
  customHeaders: { 'x-custom-token': 'saved-token' },
  capabilities: {},
});

it('retains draft credentials only for the exact origin and reports tested text support', async () => {
  const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const samePort = String(url).includes(':1234/');
    expect(headers.get('authorization')).toBe(samePort ? 'Bearer saved-key' : null);
    expect(headers.get('x-custom-token')).toBe(samePort ? 'saved-token' : null);
    const body = String(url).endsWith('/models') ? { data: [{ id: 'listed' }] } : { choices: [{ message: { content: 'pong' } }] };
    return new Response(JSON.stringify(body));
  });
  const proxy = createModelProxy({ hasPermission: async () => true, profiles: async () => [old], fetchImpl });
  const draft = { ...old, apiKey: undefined, customHeaders: { 'x-custom-token': '••••••••' } };
  expect(await proxy.listModelsDraft({ ...draft, modelId: '' })).toEqual({ models: ['listed'] });
  expect(await proxy.probeDraft(draft)).toMatchObject({ ok: true, tested: ['text'] });
  expect(await proxy.probeDraft({ ...draft, baseUrl: 'http://127.0.0.1:1235/v1' })).toMatchObject({ ok: true, tested: ['text'] });
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it('rejects unrelated HTML or unrelated valid JSON at the draft completion endpoint', async () => {
  const proxy = createModelProxy({
    hasPermission: async () => true,
    profiles: async () => [],
    fetchImpl: vi.fn(async () => new Response(JSON.stringify({ service: 'reverse proxy', authenticated: false }))),
  });
  expect(await proxy.probeDraft(old)).toMatchObject({ ok: false, error: expect.stringContaining('文本') });
});
