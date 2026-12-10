import { describe, expect, it } from 'vitest';
import { transcribeCloud } from '../src/asr/cloud';
import type { CloudAsrConfig } from '../src/asr/types';

const config: CloudAsrConfig = {
  protocol: 'openai_compatible',
  baseUrl: 'https://api.example.test/v1',
  modelId: 'whisper-1',
  apiKey: 'test-key',
};

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('transcribeCloud', () => {
  it.each([
    {},
    { error: { message: 'private provider detail' } },
    { segments: [{ start: -1, end: 1, text: 'bad' }] },
  ])(
    'treats an HTTP 200 payload without a valid transcript as a provider failure',
    async (payload) => {
      await expect(
        transcribeCloud(
          config,
          {
            sessionId: '0190a5e6-0000-7000-8000-000000000001',
            audio: new Blob(['audio'], { type: 'audio/webm' }),
            durationMs: 1000,
          },
          { fetch: async () => response(payload) },
        ),
      ).rejects.toThrow(/响应/);
    },
  );

  it('allows an explicit empty transcript for a silent recording', async () => {
    await expect(
      transcribeCloud(
        config,
        {
          sessionId: '0190a5e6-0000-7000-8000-000000000001',
          audio: new Blob(['audio'], { type: 'audio/webm' }),
          durationMs: 1000,
        },
        { fetch: async () => response({ text: '', segments: [] }) },
      ),
    ).resolves.toEqual([]);
  });
  it('requests verbose segment and word timings from OpenAI-compatible endpoints', async () => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    const result = await transcribeCloud(
      config,
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 2_000,
      },
      {
        fetch: async (input, init) => {
          requestUrl = String(input);
          requestInit = init;
          return response({
            text: '点击按钮',
            segments: [{ start: 0.2, end: 1.2, text: '点击按钮' }],
            words: [
              { start: 0.2, end: 0.6, word: '点击' },
              { start: 0.7, end: 1.2, word: '按钮' },
            ],
          });
        },
        sleep: async () => undefined,
      },
    );

    expect(requestUrl).toBe('https://api.example.test/v1/audio/transcriptions');
    expect(requestInit?.redirect).toBe('error');
    const form = requestInit?.body as FormData;
    expect(form.get('response_format')).toBe('verbose_json');
    expect(form.getAll('timestamp_granularities[]')).toEqual(['segment', 'word']);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ startMs: 200, endMs: 1200, text: '点击按钮' });
    expect(result[0]?.words).toEqual([
      { word: '点击', startMs: 200, endMs: 600 },
      { word: '按钮', startMs: 700, endMs: 1200 },
    ]);
  });

  it('retries transient failures with exponential delays and preserves the final error', async () => {
    const sleeps: number[] = [];
    let attempts = 0;
    const result = await transcribeCloud(
      config,
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 1_000,
      },
      {
        fetch: async () =>
          ++attempts < 3 ? response({ error: 'busy' }, 503) : response({ text: '完成' }),
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        retryDelaysMs: [10, 20],
      },
    );

    expect(result[0]?.text).toBe('完成');
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it('falls back to plain JSON when verbose timestamps are rejected', async () => {
    const formats: string[] = [];
    const result = await transcribeCloud(
      config,
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 1_500,
      },
      {
        fetch: async (_input, init) => {
          const form = init?.body as FormData;
          formats.push(String(form.get('response_format')));
          if (form.get('response_format') === 'verbose_json')
            return response({ error: 'unsupported response_format' }, 400);
          return response({ text: 'hello world' });
        },
        sleep: async () => undefined,
        retryDelaysMs: [],
      },
    );

    expect(formats).toEqual(['verbose_json', 'json']);
    expect(result[0]).toMatchObject({ startMs: 0, endMs: 1500, text: 'hello world' });
  });

  it('uploads Gemini Transcribe audio and parses exact word annotations', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const result = await transcribeCloud(
      {
        protocol: 'google_gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        modelId: 'gemini-3.5-transcribe',
        apiKey: 'gemini-key',
      },
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 4_000,
      },
      {
        fetch: async (input, request) => {
          const url = String(input);
          requests.push({ url, init: request });
          if (request?.method === 'DELETE') return new Response(null, { status: 204 });
          if (url.endsWith('/upload-1')) {
            return response({
              file: {
                uri: 'https://generativelanguage.googleapis.com/files/audio-1',
                name: 'files/audio-1',
                mimeType: 'audio/webm',
              },
            });
          }
          if (url.endsWith('/upload/v1beta/files')) {
            return new Response(null, {
              status: 200,
              headers: {
                'x-goog-upload-url':
                  'https://generativelanguage.googleapis.com/upload/v1beta/files/upload-1',
              },
            });
          }
          return response({
            steps: [
              {
                type: 'model_output',
                content: [
                  {
                    type: 'text',
                    text: '点开页面。',
                    annotations: [
                      {
                        type: 'word_info',
                        text: '点开',
                        start_offset: '0.500s',
                        end_offset: '1.000s',
                      },
                      {
                        type: 'word_info',
                        text: '页面。',
                        start_offset: '1.100s',
                        end_offset: '2.100s',
                      },
                      {
                        type: 'word_info',
                        text: 'Continue.',
                        start_offset: '3.700s',
                        end_offset: '3.950s',
                      },
                    ],
                  },
                ],
              },
            ],
          });
        },
        sleep: async () => undefined,
      },
    );

    expect(requests.map((request) => request.url)).toEqual([
      'https://generativelanguage.googleapis.com/upload/v1beta/files',
      'https://generativelanguage.googleapis.com/upload/v1beta/files/upload-1',
      'https://generativelanguage.googleapis.com/v1beta/interactions',
      'https://generativelanguage.googleapis.com/v1beta/files/audio-1',
    ]);
    expect(new Headers(requests[0]?.init?.headers).get('x-goog-api-key')).toBe(
      'gemini-key',
    );
    expect(new Headers(requests[1]?.init?.headers).has('x-goog-api-key')).toBe(false);
    expect(requests[1]?.init?.body).toBeInstanceOf(Blob);
    const interactionBody = JSON.parse(String(requests[2]?.init?.body));
    expect(interactionBody).toMatchObject({
      model: 'models/gemini-3.5-transcribe',
      input: [
        {
          type: 'file',
          file_uri: 'https://generativelanguage.googleapis.com/files/audio-1',
        },
      ],
      generation_config: {
        transcription_config: {
          mode: { type: 'verbatim', timestamp_granularities: ['word'] },
        },
      },
    });
    expect(result[0]).toMatchObject({
      startMs: 500,
      endMs: 2100,
      text: '点开页面。',
      words: [
        { word: '点开', startMs: 500, endMs: 1000 },
        { word: '页面。', startMs: 1100, endMs: 2100 },
      ],
    });
    expect(result[1]).toMatchObject({ startMs: 3700, endMs: 3950, text: 'Continue.' });
  });

  it('uses inline generic Gemini transcription without trusting generated timestamps', async () => {
    let url = '';
    let body: Record<string, unknown> | undefined;
    const result = await transcribeCloud(
      {
        protocol: 'google_gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        modelId: 'gemini-2.5-flash',
        apiKey: 'gemini-key',
      },
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 4_000,
      },
      {
        fetch: async (input, init) => {
          url = String(input);
          body = JSON.parse(String(init?.body));
          return response({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: '{"segments":[{"start":1,"end":2,"text":"不可信时间"}],"words":[{"start":1,"end":2,"word":"不可信"}]}',
                    },
                  ],
                },
              },
            ],
          });
        },
        sleep: async () => undefined,
      },
    );

    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(body?.contents).toBeDefined();
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ startMs: 0, endMs: 4_000, text: '不可信时间' });
    expect(result[0]?.words).toBeUndefined();
  });

  it('deletes a Gemini upload after the interaction request fails', async () => {
    const requests: Array<{ url: string; method: string }> = [];
    await expect(
      transcribeCloud(
        {
          protocol: 'google_gemini',
          baseUrl: 'https://generativelanguage.googleapis.com',
          modelId: 'gemini-3.5-transcribe',
          apiKey: 'gemini-key',
        },
        {
          sessionId: '0190a5e6-0000-7000-8000-000000000001',
          audio: new Blob(['audio'], { type: 'audio/webm' }),
          durationMs: 4_000,
        },
        {
          fetch: async (input, init) => {
            const url = String(input);
            requests.push({ url, method: init?.method ?? 'GET' });
            if (init?.method === 'DELETE') return new Response(null, { status: 204 });
            if (url.endsWith('/upload/v1beta/files')) {
              return new Response(null, {
                status: 200,
                headers: {
                  'x-goog-upload-url':
                    'https://generativelanguage.googleapis.com/upload/v1beta/files/upload-1',
                },
              });
            }
            if (init?.method === 'POST' && url.endsWith('/upload-1')) {
              return response({
                file: {
                  uri: 'https://generativelanguage.googleapis.com/files/audio-1',
                  name: 'files/audio-1',
                  mime_type: 'audio/webm',
                },
              });
            }
            return response({ error: 'private upstream detail' }, 400);
          },
          retryDelaysMs: [],
          sleep: async () => undefined,
        },
      ),
    ).rejects.toThrow('HTTP 400');

    expect(requests.at(-1)).toEqual({
      url: 'https://generativelanguage.googleapis.com/v1beta/files/audio-1',
      method: 'DELETE',
    });
  });

  it('redacts optional cloud prompt text before sending it', async () => {
    let form: FormData | undefined;
    await transcribeCloud(
      config,
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 1_000,
        prompt: '联系 13800138000',
        redact: true,
      },
      {
        fetch: async (_input, init) => {
          form = init?.body as FormData;
          return response({ text: '完成' });
        },
        sleep: async () => undefined,
      },
    );

    expect(form?.get('prompt')).toBe('联系 [PHONE]');
  });

  it('does not disclose response bodies or credentials in terminal errors', async () => {
    await expect(
      transcribeCloud(
        config,
        {
          sessionId: '0190a5e6-0000-7000-8000-000000000001',
          audio: new Blob(['audio'], { type: 'audio/webm' }),
          durationMs: 1_000,
        },
        {
          fetch: async () => response({ error: 'token secret response detail' }, 401),
          sleep: async () => undefined,
          retryDelaysMs: [],
        },
      ),
    ).rejects.toThrow('HTTP 401');
  });

  it('aborts a request after its configured timeout', async () => {
    let aborted = false;
    await expect(
      transcribeCloud(
        config,
        {
          sessionId: '0190a5e6-0000-7000-8000-000000000001',
          audio: new Blob(['audio'], { type: 'audio/webm' }),
          durationMs: 1_000,
        },
        {
          fetch: async (_input, init) => {
            init?.signal?.addEventListener('abort', () => {
              aborted = true;
            });
            return new Promise<Response>(() => undefined);
          },
          sleep: async () => undefined,
          retryDelaysMs: [],
          timeoutMs: 1,
        },
      ),
    ).rejects.toThrow('超时');
    expect(aborted).toBe(true);
  });

  it('retries when response headers arrive but the transcript body stalls', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const transcripts = await transcribeCloud(
      config,
      {
        sessionId: '0190a5e6-0000-7000-8000-000000000001',
        audio: new Blob(['audio'], { type: 'audio/webm' }),
        durationMs: 1000,
      },
      {
        fetch: async () => {
          attempts += 1;
          return attempts === 1
            ? new Response(new ReadableStream())
            : response({ text: 'complete' });
        },
        timeoutMs: 50,
        retryDelaysMs: [500, 1000],
        sleep: async (delay) => {
          delays.push(delay);
        },
      },
    );
    expect(delays).toEqual([500]);
    expect(transcripts[0]?.text).toBe('complete');
  }, 1200);
});
