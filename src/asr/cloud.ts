import { TranscriptSegmentSchema } from '../types/schema';
import type { CloudAsrConfig, CloudAsrDependencies, CloudAsrInput } from './types';
import { redactSensitiveText } from '../privacy/redactor';
import { groupTimedWords } from './timing';

const DEFAULT_RETRY_DELAYS_MS = [500, 1_000];
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_ASR_ERROR_DETAIL = 200;

function extractUpstreamErrorMessage(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as { error?: unknown; message?: unknown };
      if (record.error && typeof record.error === 'object' && !Array.isArray(record.error)) {
        const msg = (record.error as { message?: unknown }).message;
        if (typeof msg === 'string' && msg.trim()) return msg.trim();
      }
      if (typeof record.error === 'string' && record.error.trim()) return record.error.trim();
      if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
    }
  } catch {
    // non-JSON upstream body: ignore raw HTML/stack dumps
  }
  return '';
}

function sanitizeAsrErrorDetail(
  body: string,
  config?: Pick<CloudAsrConfig, 'apiKey' | 'customHeaders'>,
): string {
  const rawMessage = extractUpstreamErrorMessage(body);
  if (!rawMessage) return '';
  const headers = Object.values(config?.customHeaders ?? {});
  const authTokens = headers.flatMap((value) => {
    const token = /^(?:Bearer|Basic)\s+(\S+)$/i.exec(value)?.[1];
    return token ? [token] : [];
  });
  const secrets = [config?.apiKey ?? '', ...headers, ...authTokens]
    .filter(Boolean)
    .flatMap((value) => [value, encodeURIComponent(value)])
    .sort((a, b) => b.length - a.length);
  const withoutSecrets = secrets.reduce(
    (value, secret) => value.replaceAll(secret, '[REDACTED]'),
    rawMessage,
  );
  const withoutUrlCredentials = withoutSecrets.replace(
    /([?&](?:key|api[_-]?key|access[_-]?token|auth(?:orization)?|token|signature|sig)=)[^&#\s"'<>]+/gi,
    '$1[REDACTED]',
  );
  return redactSensitiveText(withoutUrlCredentials, true)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ASR_ERROR_DETAIL);
}

interface TimedText {
  start?: number;
  end?: number;
  text?: string;
  word?: string;
}

interface SegmentInput {
  startMs: number;
  endMs: number;
  text: string;
  words?: Array<{ word: string; startMs: number; endMs: number }>;
}

class AsrRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
    readonly unsupportedVerbose = false,
  ) {
    super(message);
  }
}

function endpointFor(config: CloudAsrConfig): string {
  const base = config.baseUrl.replace(/\/+$/, '');
  if (config.protocol === 'openai_compatible') {
    return base.endsWith('/audio/transcriptions') ? base : `${base}/audio/transcriptions`;
  }
  const apiBase = base.endsWith('/v1beta') ? base : `${base}/v1beta`;
  return `${apiBase}/models/${encodeURIComponent(config.modelId)}:generateContent`;
}

function secondsToMs(value: unknown, durationMs: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(durationMs, Math.round(value * 1000));
}

function normalizeSegments(
  raw: unknown,
  sessionId: string,
  durationMs: number,
  provider: string,
  makeId: () => string,
): ReturnType<typeof TranscriptSegmentSchema.parse>[] {
  if (!raw || typeof raw !== 'object') throw new AsrRequestError('ASR 响应缺少转写内容');
  const payload = raw as {
    text?: unknown;
    segments?: unknown;
    words?: unknown;
    error?: unknown;
  };
  if (payload.error) throw new AsrRequestError('ASR 响应报告了提供方错误');
  const segments = Array.isArray(payload.segments) ? payload.segments : [];
  const words = Array.isArray(payload.words) ? payload.words : [];
  let parsed: SegmentInput[] = segments.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const segment = entry as TimedText;
    const startMs = secondsToMs(segment.start, durationMs);
    const endMs = secondsToMs(segment.end, durationMs);
    const text = typeof segment.text === 'string' ? segment.text.trim() : '';
    if (startMs === undefined || endMs === undefined || endMs < startMs || !text)
      return [];
    return [{ startMs, endMs, text }];
  });

  const normalizedWords = words.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const word = entry as TimedText;
    const startMs = secondsToMs(word.start, durationMs);
    const endMs = secondsToMs(word.end, durationMs);
    const text = typeof word.word === 'string' ? word.word.trim() : '';
    if (startMs === undefined || endMs === undefined || endMs < startMs || !text)
      return [];
    return [{ word: text, startMs, endMs }];
  });

  if (parsed.length === 0 && normalizedWords.length > 0) {
    parsed = groupTimedWords(normalizedWords);
  } else if (
    parsed.length === 0 &&
    typeof payload.text === 'string' &&
    payload.text.trim()
  ) {
    parsed = [{ startMs: 0, endMs: durationMs, text: payload.text.trim() }];
  }
  if (
    parsed.length === 0 &&
    payload.text !== '' &&
    !(Array.isArray(payload.segments) && payload.segments.length === 0)
  ) {
    throw new AsrRequestError('ASR 响应缺少有效转写内容');
  }

  return parsed
    .sort((a, b) => a.startMs - b.startMs)
    .map((segment) =>
      TranscriptSegmentSchema.parse({
        id: makeId(),
        sessionId,
        ...segment,
        ...(normalizedWords.length > 0
          ? {
              words: normalizedWords.filter(
                (word) => word.startMs >= segment.startMs && word.endMs <= segment.endMs,
              ),
            }
          : {}),
        provider,
      }),
    );
}

function createResponseJsonReader(config?: Pick<CloudAsrConfig, 'apiKey' | 'customHeaders'>) {
  return async function responseJson(response: Response): Promise<unknown> {
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const unsupportedVerbose =
        (response.status === 400 || response.status === 422) &&
        /verbose_json|timestamp_granularities|response.format/i.test(body);
      const detail = sanitizeAsrErrorDetail(body, config);
      throw new AsrRequestError(
        detail ? `ASR 请求失败（HTTP ${response.status}：${detail}）` : `ASR 请求失败（HTTP ${response.status}）`,
        response.status,
        response.status === 408 || response.status === 429 || response.status >= 500,
        unsupportedVerbose,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new AsrRequestError('ASR 响应不是有效 JSON');
    }
  };
}

function isUnsupportedVerbose(error: unknown): boolean {
  return error instanceof AsrRequestError && error.unsupportedVerbose;
}

async function requestWithTimeout<T>(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new AsrRequestError(`ASR 请求超时（${timeoutMs}ms）`, undefined, true));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      fetcher(url, {
        ...init,
        signal: controller.signal,
        redirect: 'error',
        credentials: 'omit',
      }).then(read),
      timeout,
    ]);
  } catch (error) {
    if (error instanceof AsrRequestError) throw error;
    throw new AsrRequestError('ASR 网络请求失败', undefined, true);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

function openAiForm(
  input: CloudAsrInput,
  responseFormat: 'verbose_json' | 'json' | 'glm',
  redact: boolean,
): FormData {
  const form = new FormData();
  form.set(
    'file',
    input.audio,
    input.audio.type.startsWith('audio/')
      ? `recording.${input.audio.type.split('/')[1]?.split(';')[0] || 'webm'}`
      : 'recording.webm',
  );
  if (responseFormat === 'glm') form.set('stream', 'false');
  else form.set('response_format', responseFormat);
  if (input.prompt?.trim()) form.set('prompt', redactSensitiveText(input.prompt, redact));
  if (responseFormat === 'verbose_json') {
    form.append('timestamp_granularities[]', 'segment');
    form.append('timestamp_granularities[]', 'word');
  }
  return form;
}

async function requestOpenAi(
  config: CloudAsrConfig,
  input: CloudAsrInput,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const headers = new Headers(config.customHeaders);
  headers.delete('Content-Type');
  if (config.apiKey) headers.set('Authorization', `Bearer ${config.apiKey}`);
  const url = endpointFor(config);
  const makeRequest = async (format: 'verbose_json' | 'json' | 'glm') => {
    const form = openAiForm(input, format, input.redact !== false);
    form.set('model', config.modelId);
    return requestWithTimeout(
      fetcher,
      url,
      { method: 'POST', headers, body: form },
      timeoutMs,
      createResponseJsonReader(config),
    );
  };
  if (/^glm-asr(?:-|$)/i.test(config.modelId)) return makeRequest('glm');
  try {
    return await makeRequest('verbose_json');
  } catch (error) {
    if (isUnsupportedVerbose(error)) return makeRequest('json');
    throw error;
  }
}

function geminiBase(config: CloudAsrConfig): string {
  return config.baseUrl.replace(/\/+$/, '').replace(/\/v1beta$/, '');
}

function geminiHeaders(config: CloudAsrConfig): Headers {
  const headers = new Headers(config.customHeaders);
  headers.delete('Authorization');
  headers.set('x-goog-api-key', config.apiKey ?? '');
  headers.set('Content-Type', 'application/json');
  return headers;
}

function parseTimedOffset(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(value.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  return Number.isFinite(amount)
    ? Math.round(amount * (match[2] === 'ms' ? 1 : 1000))
    : undefined;
}

interface GeminiWordAnnotation {
  type?: unknown;
  text?: unknown;
  start_offset?: unknown;
  end_offset?: unknown;
}

function interactionSegments(
  value: unknown,
  sessionId: string,
  durationMs: number,
  provider: string,
  makeId: () => string,
) {
  if (!value || typeof value !== 'object')
    throw new AsrRequestError('Gemini ASR 响应缺少转写内容');
  const response = value as {
    status?: unknown;
    output_text?: unknown;
    steps?: Array<{
      content?: Array<{ text?: unknown; annotations?: GeminiWordAnnotation[] }>;
    }>;
  };
  if (response.status && response.status !== 'completed') {
    throw new AsrRequestError('Gemini ASR 响应未完成转写');
  }
  const segments = (response.steps ?? []).flatMap((step) =>
    (step.content ?? []).flatMap((content) => {
      const text = typeof content.text === 'string' ? content.text.trim() : '';
      const words = (content.annotations ?? []).flatMap((annotation) => {
        if (
          annotation.type !== 'word_info' ||
          typeof annotation.text !== 'string' ||
          !annotation.text.trim()
        )
          return [];
        const startMs = parseTimedOffset(annotation.start_offset);
        const endMs = parseTimedOffset(annotation.end_offset);
        if (startMs === undefined || endMs === undefined || endMs < startMs) return [];
        return [
          {
            word: annotation.text,
            startMs: Math.min(durationMs, startMs),
            endMs: Math.min(durationMs, endMs),
          },
        ];
      });
      if (!text && words.length === 0) return [];
      const segmentText = text || words.map((word) => word.word).join(' ');
      if (words.length === 0) {
        return [
          {
            id: makeId(),
            sessionId,
            startMs: 0,
            endMs: durationMs,
            text: segmentText,
            provider,
          },
        ];
      }
      return groupTimedWords(words).map((segment) =>
        TranscriptSegmentSchema.parse({ ...segment, id: makeId(), sessionId, provider }),
      );
    }),
  );

  if (segments.length > 0) return segments;
  return normalizeSegments(
    { text: response.output_text },
    sessionId,
    durationMs,
    provider,
    makeId,
  );
}

async function uploadGeminiAudio(
  config: CloudAsrConfig,
  input: CloudAsrInput,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<{ uri: string; name: string }> {
  const headers = geminiHeaders(config);
  headers.set('X-Goog-Upload-Protocol', 'resumable');
  headers.set('X-Goog-Upload-Command', 'start');
  headers.set('X-Goog-Upload-Header-Content-Length', String(input.audio.size));
  headers.set('X-Goog-Upload-Header-Content-Type', input.audio.type || 'audio/webm');
  const uploadUrl = await requestWithTimeout(
    fetcher,
    `${geminiBase(config)}/upload/v1beta/files`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ file: { display_name: 'walkthrough-audio' } }),
    },
    timeoutMs,
    async (response) => {
      if (!response.ok) await createResponseJsonReader(config)(response);
      return response.headers.get('x-goog-upload-url');
    },
  );
  if (!uploadUrl) throw new AsrRequestError('Gemini 文件上传未返回上传地址');
  let parsedUploadUrl: URL;
  try {
    parsedUploadUrl = new URL(uploadUrl);
  } catch {
    throw new AsrRequestError('Gemini 返回了无效上传地址');
  }
  if (
    parsedUploadUrl.origin !== new URL(geminiBase(config)).origin ||
    parsedUploadUrl.username ||
    parsedUploadUrl.password
  ) {
    throw new AsrRequestError('Gemini 返回了非受信任上传地址');
  }

  const payload = (await requestWithTimeout(
    fetcher,
    uploadUrl,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Offset': '0',
        'X-Goog-Upload-Command': 'upload, finalize',
        'Content-Type': input.audio.type,
      },
      body: input.audio,
    },
    timeoutMs,
    createResponseJsonReader(config),
  )) as {
    file?: { uri?: unknown; name?: unknown };
  };
  const uri = payload.file?.uri;
  const name = payload.file?.name;
  if (typeof uri !== 'string' || typeof name !== 'string') {
    throw new AsrRequestError('Gemini 文件上传响应缺少文件标识');
  }
  if (!/^files\/[A-Za-z0-9_-]+$/.test(name)) {
    throw new AsrRequestError('Gemini 文件名格式无效');
  }
  return { uri, name };
}

async function deleteGeminiFile(
  config: CloudAsrConfig,
  name: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<void> {
  try {
    await requestWithTimeout(
      fetcher,
      `${geminiBase(config)}/v1beta/${name}`,
      {
        method: 'DELETE',
        headers: geminiHeaders(config),
      },
      Math.min(timeoutMs, 10_000),
      async (response) => response.body?.cancel(),
    );
  } catch {
    // Gemini expires uploaded files after 48 hours if best-effort deletion fails.
  }
}

async function requestGeminiTranscribe(
  config: CloudAsrConfig,
  input: CloudAsrInput,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  if (!config.apiKey) throw new AsrRequestError('Gemini ASR 缺少 API Key');
  if (input.audio.size > 2 * 1024 * 1024 * 1024)
    throw new AsrRequestError('Gemini 音频超过 Files API 的 2GB 限制');
  const file = await uploadGeminiAudio(config, input, fetcher, timeoutMs);
  try {
    return await requestWithTimeout(
      fetcher,
      `${geminiBase(config)}/v1beta/interactions`,
      {
        method: 'POST',
        headers: geminiHeaders(config),
        body: JSON.stringify({
          model: 'models/gemini-3.5-transcribe',
          store: false,
          input: [{ type: 'file', file_uri: file.uri }],
          generation_config: {
            transcription_config: {
              mode: { type: 'verbatim', timestamp_granularities: ['word'] },
            },
          },
        }),
      },
      timeoutMs,
      createResponseJsonReader(config),
    );
  } finally {
    await deleteGeminiFile(config, file.name, fetcher, timeoutMs);
  }
}

function genericGeminiText(value: unknown): string {
  const response = value as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = response.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();
  if (!text) throw new AsrRequestError('Gemini ASR 响应没有文本');
  try {
    const parsed = JSON.parse(text) as {
      text?: unknown;
      segments?: Array<{ text?: unknown }>;
    };
    if (typeof parsed.text === 'string') return parsed.text;
    if (Array.isArray(parsed.segments)) {
      return parsed.segments
        .map((segment) => (typeof segment.text === 'string' ? segment.text : ''))
        .filter(Boolean)
        .join('\n');
    }
  } catch {
    return text;
  }
  return text;
}

async function requestGeminiGeneric(
  config: CloudAsrConfig,
  input: CloudAsrInput,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  if (!config.apiKey) throw new AsrRequestError('Gemini ASR 缺少 API Key');
  if (Math.ceil(input.audio.size / 3) * 4 > 19_000_000)
    throw new AsrRequestError('Gemini 通用音频内联请求超过 20MB 限制');
  const bytes = new Uint8Array(await input.audio.arrayBuffer());
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  const prompt = [
    'Transcribe the supplied audio in its original languages. Return only the spoken words without timestamps.',
    input.prompt?.trim()
      ? `Transcription context: ${redactSensitiveText(input.prompt, input.redact)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: input.audio.type || 'audio/webm',
              data: btoa(binary),
            },
          },
          { text: prompt },
        ],
      },
    ],
  };
  const raw = await requestWithTimeout(
    fetcher,
    endpointFor(config),
    {
      method: 'POST',
      headers: geminiHeaders(config),
      body: JSON.stringify(body),
    },
    timeoutMs,
    createResponseJsonReader(config),
  );
  return { text: genericGeminiText(raw) };
}

export async function transcribeCloud(
  config: CloudAsrConfig,
  input: CloudAsrInput,
  dependencies: CloudAsrDependencies = {},
) {
  if (!config.baseUrl.trim() || !config.modelId.trim())
    throw new Error('ASR 配置缺少 Base URL 或模型 ID');
  const fetcher = dependencies.fetch ?? fetch;
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const retryDelays = dependencies.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const makeId = dependencies.makeId ?? (() => crypto.randomUUID());
  const provider = `${config.protocol}:${config.modelId}`;

  for (let attempt = 0; ; attempt += 1) {
    try {
      const raw =
        config.protocol === 'google_gemini'
          ? config.modelId.replace(/^models\//, '') === 'gemini-3.5-transcribe'
            ? await requestGeminiTranscribe(config, input, fetcher, timeoutMs)
            : await requestGeminiGeneric(config, input, fetcher, timeoutMs)
          : await requestOpenAi(config, input, fetcher, timeoutMs);
      return config.protocol === 'google_gemini' &&
        config.modelId.replace(/^models\//, '') === 'gemini-3.5-transcribe'
        ? interactionSegments(raw, input.sessionId, input.durationMs, provider, makeId)
        : normalizeSegments(raw, input.sessionId, input.durationMs, provider, makeId);
    } catch (error) {
      if (
        !(error instanceof AsrRequestError) ||
        !error.retryable ||
        attempt >= retryDelays.length
      ) {
        throw error instanceof AsrRequestError ? error : new Error('ASR 转写失败');
      }
      await sleep(retryDelays[attempt]!);
    }
  }
}
