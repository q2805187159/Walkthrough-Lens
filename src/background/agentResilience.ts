/**
 * Same-model upstream fault-tolerance primitives for Walkthrough Lens Agent:
 * - Deterministic 8-class error taxonomy (transient vs terminal vs overflow)
 * - Retry-After & x-ratelimit-reset-* header parsing
 * - Full Jitter exponential backoff with AbortSignal-aware sleep
 * - Stream idle stall timeout error
 *
 * Strictly operates on the user-selected model profile — NEVER silently
 * switches models or providers behind the user's back.
 */

export type ModelErrorKind =
  | 'rate_limit'
  | 'transient_server'
  | 'network_or_stream_drop'
  | 'context_overflow'
  | 'output_token_limit'
  | 'unsupported_param'
  | 'auth_or_billing'
  | 'aborted_or_policy'
  | 'unknown';

export interface ClassifiedModelError {
  kind: ModelErrorKind;
  retryable: boolean;
  status?: number;
  retryAfterMs?: number;
  reason: string;
}

export class StreamIdleTimeoutError extends Error {
  constructor(readonly idleTimeoutMs: number) {
    super(`模型流式响应超过 ${Math.round(idleTimeoutMs / 1000)} 秒无新内容，连接疑似卡死`);
    this.name = 'StreamIdleTimeoutError';
  }
}

const PERMANENT_BILLING_RE =
  /insufficient[_\s-]?(?:balance|quota|funds|credits?)|billing|account.*deactivat|余额不足|欠费|额度已用尽/iu;
/** modelProxy attaches this generic hint to every HTTP 429; strip it before checking upstream billing text. */
const SYNTHETIC_429_HINT_RE = /服务限流或余额不足，请检查用量和账户余额/gu;
const RATE_LIMIT_RE =
  /rate[_\s-]?limit|too many requests|requests? per (?:min|sec|day)|\b(?:rpm|tpm|qpm)\b|throttl|限流|请求过于频繁/iu;
const TRANSIENT_SERVER_RE =
  /overloaded|bad gateway|service unavailable|gateway timeout|temporarily unavailable|upstream.*(?:timeout|reset|unavailable|error)|server (?:error|had an error)|internal(?: server)? error|deadline exceeded|try again|at capacity|high demand|系统繁忙|服务暂时不可用|服务繁忙|负载过高|服务过载|上游.*(?:超时|异常|错误)/iu;
const NETWORK_OR_DROP_RE =
  /无法连接模型服务|读取模型服务响应失败|模型流式响应提前中断|模型服务中断了流式响应|模型服务返回了无效的流式数据|模型服务没有返回流式内容|模型服务请求超时|failed to fetch|fetch failed|network\s?error|econnreset|etimedout|econnrefused|epipe|broken pipe|socket hang up|connection reset|body stream.*abort|premature close|unexpected end of|terminated|timed?\s*out/iu;
const RETRYABLE_HTTP_STATUSES = new Set([
  408, 425, 499,
  500, 502, 503, 504,
  520, 521, 522, 523, 524, 525, 526, 529, 530,
]);
const CONTEXT_OVERFLOW_RE =
  /context[_\s-]?length[_\s-]?exceeded|maximum context length|prompt is too long|input.*too long|exceeds.*context|too many tokens|request entity too large|payload too large|请求载荷过大|超过上下文|上下文长度/iu;
const OUTPUT_TOKEN_LIMIT_KEY_RE = /max_(?:completion_|output_)?tokens|maxOutputTokens/i;
const OUTPUT_TOKEN_LIMIT_RANGE_RE =
  /exceeds?|greater|less than|maximum|too large|at most|cannot|invalid|range|超过|范围|上限|不能大于|最大/i;
const UNSUPPORTED_PARAM_RE =
  /unknown parameter|unrecognized request argument|unsupported.*(?:parameter|field|option)|stream_options|include_usage|\bstream(?:ing)?\b[^。\n]{0,80}(?:unsupported|not supported)|\btools?\b[^。\n]{0,60}(?:unsupported|not supported)|response_format/iu;
const POLICY_BLOCK_RE =
  /content_filter|prohibited_content|safety|recitation|blocklist|policy violation|内容审核|敏感内容/iu;

function extractStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  if ('status' in error && typeof (error as { status?: unknown }).status === 'number') {
    return (error as { status: number }).status;
  }
  const message = error instanceof Error ? error.message : '';
  const match = /(?:\[HTTP (\d{3})\]|HTTP (\d{3}))/.exec(message);
  return match ? Number(match[1] ?? match[2]) : undefined;
}

function extractRetryAfter(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const val = (error as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : undefined;
}

export interface ClassifyModelErrorOptions {
  /**
   * True ONLY when the user explicitly clicked Stop / cancelled the run.
   * When false, a DOMException('AbortError') originated from Chrome's internal
   * fetch timeout or stream transport reset — NOT the user — and MUST be retried.
   */
  userAborted?: boolean;
}

export function classifyModelError(
  error: unknown,
  options?: ClassifyModelErrorOptions,
): ClassifiedModelError {
  if (options?.userAborted === true) {
    return { kind: 'aborted_or_policy', retryable: false, reason: '已停止生成' };
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    if (options?.userAborted === false) {
      return {
        kind: 'network_or_stream_drop',
        retryable: true,
        reason: '上游请求超时或连接异常中断',
      };
    }
    return { kind: 'aborted_or_policy', retryable: false, reason: '已停止生成' };
  }
  if (error instanceof StreamIdleTimeoutError) {
    return { kind: 'network_or_stream_drop', retryable: true, reason: error.message };
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return {
      kind: 'network_or_stream_drop',
      retryable: true,
      reason: error.message || '模型服务请求超时',
    };
  }

  const status = extractStatus(error);
  const retryAfterMs = extractRetryAfter(error);
  const message = error instanceof Error ? error.message : String(error ?? '');

  if (status === 401 || status === 403 || status === 404) {
    return { kind: 'auth_or_billing', retryable: false, status, reason: message || `HTTP ${status}` };
  }
  const upstreamMessage = message.replace(SYNTHETIC_429_HINT_RE, '');
  if (PERMANENT_BILLING_RE.test(upstreamMessage)) {
    return { kind: 'auth_or_billing', retryable: false, status, reason: message };
  }
  if (status === 429 || RATE_LIMIT_RE.test(message)) {
    return {
      kind: 'rate_limit',
      retryable: true,
      status: status ?? 429,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      reason: status === 429 ? '上游服务限流（HTTP 429）' : '上游触发频率限制',
    };
  }
  if (status === 413 || ((status === 400 || status === 422 || status === undefined) && CONTEXT_OVERFLOW_RE.test(message))) {
    return { kind: 'context_overflow', retryable: false, status, reason: message };
  }
  if ((status === 400 || status === 422) && OUTPUT_TOKEN_LIMIT_KEY_RE.test(message) && OUTPUT_TOKEN_LIMIT_RANGE_RE.test(message)) {
    return { kind: 'output_token_limit', retryable: false, status, reason: message };
  }
  if ((status === 400 || status === 422 || status === 501) && UNSUPPORTED_PARAM_RE.test(message)) {
    return { kind: 'unsupported_param', retryable: false, status, reason: message };
  }
  if (
    (status !== undefined && RETRYABLE_HTTP_STATUSES.has(status)) ||
    TRANSIENT_SERVER_RE.test(message)
  ) {
    return {
      kind: 'transient_server',
      retryable: true,
      status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      reason: status ? `上游服务临时异常（HTTP ${status}）` : '上游服务临时不可用',
    };
  }
  if (POLICY_BLOCK_RE.test(message)) {
    return { kind: 'aborted_or_policy', retryable: false, status, reason: message };
  }
  if (NETWORK_OR_DROP_RE.test(message)) {
    return {
      kind: 'network_or_stream_drop',
      retryable: true,
      status,
      reason: message || '网络连接或流式传输中断',
    };
  }
  return { kind: 'unknown', retryable: false, status, reason: message || '模型请求失败' };
}

function readHeader(
  headers: Headers | Record<string, string | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function parseDurationStringMs(raw: string): number | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  const msOnly = /^(\d+(?:\.\d+)?)ms$/.exec(trimmed);
  if (msOnly) return Math.round(Number(msOnly[1]));
  const compound = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(
    trimmed,
  );
  if (compound && (compound[1] || compound[2] || compound[3] || compound[4])) {
    const hours = Number(compound[1] ?? 0);
    const mins = Number(compound[2] ?? 0);
    const secs = Number(compound[3] ?? 0);
    const ms = Number(compound[4] ?? 0);
    const total = Math.round(((hours * 60 + mins) * 60 + secs) * 1000 + ms);
    return total > 0 ? total : undefined;
  }
  return undefined;
}

export function parseRetryAfterMs(
  headers: Headers | Record<string, string | undefined> | undefined,
  nowMs = Date.now(),
): number | undefined {
  const retryAfter = readHeader(headers, 'retry-after')?.trim();
  if (retryAfter) {
    const asNumber = Number(retryAfter);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return Math.round(asNumber * 1000);
    }
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) {
      const delta = parsedDate - nowMs;
      if (delta > 0) return Math.round(delta);
    }
  }

  for (const headerName of ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens', 'x-ratelimit-reset']) {
    const val = readHeader(headers, headerName)?.trim();
    if (!val) continue;
    const durationMs = parseDurationStringMs(val);
    if (durationMs !== undefined) return durationMs;
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) {
      if (num > 1_000_000_000_000) {
        const delta = num - nowMs;
        if (delta > 0) return Math.round(delta);
      } else if (num > 1_000_000_000) {
        const delta = num * 1000 - nowMs;
        if (delta > 0) return Math.round(delta);
      } else {
        return Math.round(num * 1000);
      }
    }
  }

  return undefined;
}

export function computeRetryDelayMs(options: {
  attempt: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryAfterMs?: number;
  random?: () => number;
}): number {
  const minFloor = 200;
  const maxDelay = Math.max(minFloor, options.maxDelayMs);
  if (options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs) && options.retryAfterMs > 0) {
    return Math.min(maxDelay, Math.max(minFloor, Math.round(options.retryAfterMs)));
  }
  const exp = Math.min(maxDelay, options.baseDelayMs * 2 ** Math.max(0, options.attempt - 1));
  const rand = options.random ?? Math.random;
  return Math.max(minFloor, Math.round(rand() * exp));
}

export function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new DOMException('已停止生成', 'AbortError'),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error ? signal.reason : new DOMException('已停止生成', 'AbortError'),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, delayMs));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RetryScheduledEvent {
  attempt: number;
  maxRetries: number;
  delayMs: number;
  kind: ModelErrorKind;
  status?: number;
  reason: string;
}

export interface SameModelRetryOptions {
  enabled?: boolean;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  random?: () => number;
  sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  onRetryScheduled?: (event: RetryScheduledEvent) => void;
}

export const DEFAULT_AGENT_RETRY_OPTIONS = {
  enabled: true,
  maxRetries: 5,
  baseDelayMs: 1_500,
  maxDelayMs: 30_000,
  streamIdleTimeoutMs: 60_000,
} as const;

export async function withSameModelRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: SameModelRetryOptions = {},
): Promise<T> {
  const enabled = options.enabled ?? DEFAULT_AGENT_RETRY_OPTIONS.enabled;
  const maxRetries = enabled ? Math.max(0, Math.min(8, options.maxRetries ?? DEFAULT_AGENT_RETRY_OPTIONS.maxRetries)) : 0;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_AGENT_RETRY_OPTIONS.baseDelayMs;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_AGENT_RETRY_OPTIONS.maxDelayMs;
  const sleep = options.sleep ?? sleepWithAbort;

  let attempt = 0;
  for (;;) {
    options.signal?.throwIfAborted();
    try {
      return await fn(attempt);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const classified = classifyModelError(error, { userAborted: false });
      if (!classified.retryable || attempt >= maxRetries) {
        throw error;
      }
      attempt += 1;
      const delayMs = computeRetryDelayMs({
        attempt,
        baseDelayMs,
        maxDelayMs,
        retryAfterMs: classified.retryAfterMs,
        random: options.random,
      });
      options.onRetryScheduled?.({
        attempt,
        maxRetries,
        delayMs,
        kind: classified.kind,
        ...(classified.status !== undefined ? { status: classified.status } : {}),
        reason: classified.reason,
      });
      await sleep(delayMs, options.signal);
    }
  }
}
