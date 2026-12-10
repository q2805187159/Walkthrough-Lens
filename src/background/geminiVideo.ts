import type { ModelProfile } from '../types/schema';
import {
  MODEL_PROXY_TIMEOUT_MS,
  modelRequestSignal,
  modelResponseError,
  throwIfModelRequestAborted,
} from './modelProxy';

export interface GeminiVideoUploadOptions {
  maxPollAttempts?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

export interface UploadedGeminiVideo {
  uri: string;
  mimeType: string;
}

const DEFAULT_MAX_POLL_ATTEMPTS = 30;
const DEFAULT_POLL_INTERVAL_MS = 2_000;

function geminiBase(profile: ModelProfile): string {
  return profile.baseUrl.replace(/\/+$/, '').replace(/\/v1beta$/i, '');
}

function headersFor(profile: ModelProfile): Headers {
  const headers = new Headers(profile.customHeaders);
  headers.delete('Authorization');
  if (profile.apiKey) headers.set('x-goog-api-key', profile.apiKey);
  return headers;
}

async function json(response: Response, signal: AbortSignal): Promise<unknown> {
  const result = await response.json().then(
    (body: unknown) => ({ body }),
    (error: unknown) => ({ error }),
  );
  throwIfModelRequestAborted(signal);
  if ('error' in result) {
    if (result.error instanceof SyntaxError) throw new Error('Gemini 文件响应不是有效 JSON');
    throw new Error('读取 Gemini 文件响应失败，请检查网络后重试');
  }
  return result.body;
}

function fileRecord(value: unknown): { name: string; uri: string; mimeType: string; state: string } {
  const file = (value as { file?: Record<string, unknown> } | null)?.file ?? value as Record<string, unknown> | null;
  if (!file || typeof file.name !== 'string' || !/^files\/[A-Za-z0-9_-]+$/.test(file.name)
    || typeof file.uri !== 'string' || typeof file.mimeType !== 'string' || typeof file.state !== 'string') {
    throw new Error('Gemini 文件响应缺少有效 URI、名称、类型或状态');
  }
  return { name: file.name, uri: file.uri, mimeType: file.mimeType, state: file.state };
}

function validateFileUri(uri: string, base: string): void {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Gemini 文件 URI 无效');
  }
  if (parsed.origin !== new URL(base).origin || parsed.username || parsed.password || !/^\/v1beta\/files\/[A-Za-z0-9_-]+$/.test(parsed.pathname)) {
    throw new Error('Gemini 返回了非受信任文件 URI');
  }
}

function validateUploadUrl(value: string | null, base: string): string {
  if (!value) throw new Error('Gemini 文件上传未返回上传地址');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Gemini 返回了无效上传地址');
  }
  if (parsed.origin !== new URL(base).origin || parsed.username || parsed.password) {
    throw new Error('Gemini 返回了非受信任上传地址');
  }
  return parsed.href;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  throwIfModelRequestAborted(signal);
  return new Promise((resolve, reject) => {
    const done = () => {
      signal.removeEventListener('abort', aborted);
      resolve();
    };
    const aborted = () => {
      clearTimeout(timer);
      try {
        throwIfModelRequestAborted(signal);
      } catch (error) {
        reject(error);
      }
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

export async function uploadGeminiVideo(
  profile: ModelProfile,
  video: Blob,
  fetchImpl: typeof fetch = fetch,
  options: GeminiVideoUploadOptions = {},
): Promise<UploadedGeminiVideo> {
  if (profile.protocol !== 'google_gemini') throw new Error('Gemini 视频上传需要 google_gemini Profile');
  if (!profile.apiKey) throw new Error('Gemini 视频上传缺少 API Key');
  if (video.size <= 0 || !video.type.toLowerCase().startsWith('video/')) throw new Error('上传内容必须是有效视频');
  const signal = modelRequestSignal(profile.timeoutMs ?? MODEL_PROXY_TIMEOUT_MS, options.signal);
  const fetchFile = async (url: string, init: RequestInit): Promise<Response> => {
    throwIfModelRequestAborted(signal);
    let response: Response;
    try {
      response = await fetchImpl(url, { ...init, signal, redirect: 'error', credentials: 'omit' });
    } catch {
      throwIfModelRequestAborted(signal);
      throw new Error('无法连接 Gemini 文件服务，请检查网络和服务地址');
    }
    throwIfModelRequestAborted(signal);
    if (!response.ok) throw await modelResponseError(response, profile, signal);
    return response;
  };
  const base = geminiBase(profile);
  const headers = headersFor(profile);
  headers.set('X-Goog-Upload-Protocol', 'resumable');
  headers.set('X-Goog-Upload-Command', 'start');
  headers.set('X-Goog-Upload-Header-Content-Length', String(video.size));
  headers.set('X-Goog-Upload-Header-Content-Type', video.type);
  const start = await fetchFile(`${base}/upload/v1beta/files`, {
    method: 'POST', headers, body: JSON.stringify({ file: { display_name: 'walkthrough-video' } }),
  });
  const uploadUrl = validateUploadUrl(start.headers.get('x-goog-upload-url'), base);
  const uploadHeaders = new Headers({
    'X-Goog-Upload-Offset': '0',
    'X-Goog-Upload-Command': 'upload, finalize',
    'Content-Type': video.type,
  });
  const uploaded = fileRecord(await json(await fetchFile(uploadUrl, {
    method: 'POST', headers: uploadHeaders, body: video,
  }), signal));
  validateFileUri(uploaded.uri, base);
  if (uploaded.mimeType.toLowerCase() !== video.type.toLowerCase()) throw new Error('Gemini 返回的视频类型与上传文件不一致');
  if (uploaded.state === 'ACTIVE') return { uri: uploaded.uri, mimeType: uploaded.mimeType };
  if (uploaded.state !== 'PROCESSING') throw new Error(`Gemini 视频处理失败（${uploaded.state}）`);

  const maxPollAttempts = options.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  if (!Number.isInteger(maxPollAttempts) || maxPollAttempts < 1 || maxPollAttempts > 60) throw new Error('Gemini 状态轮询次数必须在 1 到 60 之间');
  for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
    if (pollIntervalMs > 0) await sleep(pollIntervalMs, signal);
    const result = fileRecord(await json(await fetchFile(`${base}/v1beta/${uploaded.name}`, {
      method: 'GET', headers: headersFor(profile),
    }), signal));
    validateFileUri(result.uri, base);
    if (result.mimeType.toLowerCase() !== video.type.toLowerCase()) throw new Error('Gemini 返回的视频类型与上传文件不一致');
    if (result.state === 'ACTIVE') return { uri: result.uri, mimeType: result.mimeType };
    if (result.state !== 'PROCESSING') throw new Error(`Gemini 视频处理失败（${result.state}）`);
  }
  throw new Error(`Gemini 视频处理超出轮询上限（${maxPollAttempts} 次），文件尚未 ACTIVE`);
}
