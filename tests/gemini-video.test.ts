import { describe, expect, it, vi } from 'vitest';
import type { ModelProfile } from '../src/types/schema';
import { uploadGeminiVideo } from '../src/background/geminiVideo';

const profile: ModelProfile = {
  id: 'gemini',
  profileName: 'Gemini',
  protocol: 'google_gemini',
  baseUrl: 'https://generativelanguage.googleapis.com',
  apiKey: 'secret-key',
  modelId: 'gemini-test',
  customHeaders: {},
  extraBody: {},
  builtIn: false,
  capabilities: {
    supportsNativeVideo: 'gemini_files_api',
    supportsMixedVideoAndImage: true,
    supportsMultiImage: true,
    maxImagesPerTurn: 16,
    supportsNativeAudio: true,
    supportsStructuredOutput: 'json_schema',
    supportsToolCalling: true,
    maxPayloadMB: 2000,
  },
};

describe('Gemini video upload', () => {
  it('uploads resumably, polls ACTIVE with a bound, and returns file URI', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith('/upload/v1beta/files')) {
        return new Response(null, { status: 200, headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/session-1' } });
      }
      if (url.endsWith('/upload/session-1')) return Response.json({ file: { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'video/mp4', state: 'PROCESSING' } });
      if (url.endsWith('/v1beta/files/abc')) return Response.json({ name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'video/mp4', state: 'ACTIVE' });
      throw new Error(`Unexpected URL: ${url}`);
    });

    const uploaded = await uploadGeminiVideo(profile, new Blob(['video'], { type: 'video/mp4' }), fetchImpl);
    expect(uploaded).toEqual({ uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'video/mp4' });
    expect(requests.map(({ url }) => url)).toEqual([
      'https://generativelanguage.googleapis.com/upload/v1beta/files',
      'https://generativelanguage.googleapis.com/upload/session-1',
      'https://generativelanguage.googleapis.com/v1beta/files/abc',
    ]);
    expect(new Headers(requests[0]?.init?.headers).get('x-goog-upload-protocol')).toBe('resumable');
    expect(new Headers(requests[1]?.init?.headers).get('x-goog-upload-command')).toBe('upload, finalize');
  });

  it('rejects an upload session URL outside the configured Gemini origin', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, {
      status: 200,
      headers: { 'x-goog-upload-url': 'https://attacker.example/upload/session' },
    }));
    await expect(uploadGeminiVideo(profile, new Blob(['x'], { type: 'video/mp4' }), fetchImpl)).rejects.toThrow(/trusted|受信任/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('stops polling when the file never becomes ACTIVE', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/upload/v1beta/files')) return new Response(null, { status: 200, headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/session-2' } });
      if (url.endsWith('/upload/session-2')) return Response.json({ file: { name: 'files/slow', uri: 'https://generativelanguage.googleapis.com/v1beta/files/slow', mimeType: 'video/mp4', state: 'PROCESSING' } });
      return Response.json({ name: 'files/slow', uri: 'https://generativelanguage.googleapis.com/v1beta/files/slow', mimeType: 'video/mp4', state: 'PROCESSING' });
    });
    await expect(uploadGeminiVideo(profile, new Blob(['x'], { type: 'video/mp4' }), fetchImpl, { maxPollAttempts: 2, pollIntervalMs: 0 })).rejects.toThrow(/processing|ACTIVE/i);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('forwards the caller abort through upload and stops before polling', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      if (url.endsWith('/upload/v1beta/files')) {
        return new Response(null, { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/session-3' } });
      }
      controller.abort();
      return Response.json({ file: {
        name: 'files/stopped', uri: 'https://generativelanguage.googleapis.com/v1beta/files/stopped',
        mimeType: 'video/mp4', state: 'PROCESSING',
      } });
    });
    await expect(uploadGeminiVideo(profile, new Blob(['x'], { type: 'video/mp4' }), fetchImpl, {
      signal: controller.signal, pollIntervalMs: 0,
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  });

  it('reports a network interruption while reading the uploaded video metadata', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/upload/v1beta/files')) {
        return new Response(null, { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/session-4' } });
      }
      return new Response(new ReadableStream({
        start(stream) {
          stream.error(new TypeError('transport contained secret-key'));
        },
      }));
    });
    await expect(uploadGeminiVideo(profile, new Blob(['x'], { type: 'video/mp4' }), fetchImpl))
      .rejects.toThrow('读取 Gemini 文件响应失败，请检查网络后重试');
  });
});
