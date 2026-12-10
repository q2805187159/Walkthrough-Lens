import { describe, expect, it, vi } from 'vitest';
import {
  classifyModelError,
  computeRetryDelayMs,
  DEFAULT_AGENT_RETRY_OPTIONS,
  parseRetryAfterMs,
  sleepWithAbort,
  StreamIdleTimeoutError,
  withSameModelRetry,
} from '../src/background/agentResilience';
import { ModelEndpointError } from '../src/background/modelProxy';

describe('agentResilience — error classification & Retry-After parsing', () => {
  it.each([
    ['HTTP 429 rate limit', new ModelEndpointError(429, 'Rate limit exceeded', 3_000), 'rate_limit', true],
    ['HTTP 429 wrapped with modelProxy generic hint', new ModelEndpointError(429, '模型端点请求失败（HTTP 429）。服务限流或余额不足，请检查用量和账户余额。Rate limit exceeded', 1_000), 'rate_limit', true],
    ['HTTP 429 permanent billing exhaustion', new ModelEndpointError(429, 'insufficient_balance: please recharge'), 'auth_or_billing', false],
    ['HTTP 502 bad gateway', new ModelEndpointError(502, 'Bad Gateway'), 'transient_server', true],
    ['HTTP 524 Cloudflare gateway timeout', new ModelEndpointError(524, 'A timeout occurred'), 'transient_server', true],
    ['HTTP 520 Cloudflare unknown error', new ModelEndpointError(520, 'Web server returned an unknown error'), 'transient_server', true],
    ['HTTP 499 client closed request', new ModelEndpointError(499, 'Client Closed Request'), 'transient_server', true],
    ['HTTP 529 Anthropic overloaded', new ModelEndpointError(529, 'Overloaded'), 'transient_server', true],
    ['HTTP 408 timeout', new ModelEndpointError(408, 'Request timeout'), 'transient_server', true],
    ['network fetch failure', new Error('无法连接模型服务，请检查网络和服务地址'), 'network_or_stream_drop', true],
    ['response read failure', new Error('读取模型服务响应失败，请检查网络后重试'), 'network_or_stream_drop', true],
    ['premature SSE EOF', new Error('模型流式响应提前中断'), 'network_or_stream_drop', true],
    ['SSE stream interrupted error', new Error('模型服务中断了流式响应'), 'network_or_stream_drop', true],
    ['malformed SSE JSON chunk', new Error('模型服务返回了无效的流式数据'), 'network_or_stream_drop', true],
    ['empty stream body', new Error('模型服务没有返回流式内容'), 'network_or_stream_drop', true],
    ['upstream internal error string', new Error('The server had an error processing your request. Sorry about that!'), 'transient_server', true],
    ['stream idle stall timeout', new StreamIdleTimeoutError(35_000), 'network_or_stream_drop', true],
    ['DOMException TimeoutError', new DOMException('signal timed out', 'TimeoutError'), 'network_or_stream_drop', true],
    ['context length exceeded 400', new ModelEndpointError(400, 'This model maximum context length is 128000 tokens'), 'context_overflow', false],
    ['HTTP 413 payload too large', new ModelEndpointError(413, 'Request Entity Too Large'), 'context_overflow', false],
    ['max_tokens range 400', new ModelEndpointError(400, 'max_tokens exceeds maximum allowed 8192'), 'output_token_limit', false],
    ['unsupported stream_options 400', new ModelEndpointError(400, 'Unknown parameter: stream_options'), 'unsupported_param', false],
    ['HTTP 401 unauthorized', new ModelEndpointError(401, 'Invalid API key'), 'auth_or_billing', false],
    ['HTTP 403 forbidden', new ModelEndpointError(403, 'Forbidden'), 'auth_or_billing', false],
    ['HTTP 404 model not found', new ModelEndpointError(404, 'Model not found'), 'auth_or_billing', false],
    ['user abort', new DOMException('已停止生成', 'AbortError'), 'aborted_or_policy', false],
    ['safety block', new Error('Response blocked by SAFETY content_filter'), 'aborted_or_policy', false],
  ])('classifies %s as %s (retryable=%s)', (_label, error, expectedKind, expectedRetryable) => {
    const classified = classifyModelError(error);
    expect(classified.kind).toBe(expectedKind);
    expect(classified.retryable).toBe(expectedRetryable);
  });

  it('parses Retry-After seconds, HTTP-date, and x-ratelimit-reset duration headers', () => {
    const now = Date.UTC(2026, 11, 7, 10, 0, 0);
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '4' }), now)).toBe(4_000);
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '1.5' }), now)).toBe(1_500);
    expect(
      parseRetryAfterMs(
        new Headers({ 'retry-after': new Date(now + 6_000).toUTCString() }),
        now,
      ),
    ).toBe(6_000);
    expect(parseRetryAfterMs(new Headers({ 'x-ratelimit-reset-requests': '2.5s' }), now)).toBe(2_500);
    expect(parseRetryAfterMs(new Headers({ 'x-ratelimit-reset-tokens': '750ms' }), now)).toBe(750);
    expect(parseRetryAfterMs(new Headers({ 'x-ratelimit-reset-requests': '1m10s' }), now)).toBe(70_000);
    expect(parseRetryAfterMs(new Headers({ 'retry-after': 'invalid' }), now)).toBeUndefined();
  });

  it('computes capped Retry-After delay and Full Jitter exponential backoff', () => {
    expect(
      computeRetryDelayMs({ attempt: 1, baseDelayMs: 1_000, maxDelayMs: 10_000, retryAfterMs: 45_000 }),
    ).toBe(10_000);
    expect(
      computeRetryDelayMs({ attempt: 1, baseDelayMs: 1_000, maxDelayMs: 10_000, retryAfterMs: 2_500 }),
    ).toBe(2_500);
    expect(
      computeRetryDelayMs({
        attempt: 3,
        baseDelayMs: 1_000,
        maxDelayMs: 10_000,
        random: () => 0.5,
      }),
    ).toBe(2_000);
    expect(
      computeRetryDelayMs({
        attempt: 1,
        baseDelayMs: 1_000,
        maxDelayMs: 10_000,
        random: () => 0,
      }),
    ).toBe(200);
  });
});

describe('withSameModelRetry', () => {
  it('retries transient 429 and 502 errors on the same model and reports retry_scheduled metadata', async () => {
    const scheduled: Array<{ attempt: number; maxRetries: number; delayMs: number; kind: string }> = [];
    let calls = 0;
    const result = await withSameModelRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new ModelEndpointError(429, 'Rate limit', 15);
        if (calls === 2) throw new ModelEndpointError(502, 'Bad Gateway');
        return 'ok-on-3rd';
      },
      {
        maxRetries: 3,
        baseDelayMs: 10,
        maxDelayMs: 50,
        sleep: async () => undefined,
        onRetryScheduled: (info) =>
          scheduled.push({
            attempt: info.attempt,
            maxRetries: info.maxRetries,
            delayMs: info.delayMs,
            kind: info.kind,
          }),
      },
    );
    expect(result).toBe('ok-on-3rd');
    expect(calls).toBe(3);
    expect(scheduled).toHaveLength(2);
    expect(scheduled[0]).toMatchObject({ attempt: 1, maxRetries: 3, kind: 'rate_limit' });
    expect(scheduled[1]).toMatchObject({ attempt: 2, maxRetries: 3, kind: 'transient_server' });
  });

  it('never retries terminal 401/403/context_overflow errors', async () => {
    const fn = vi.fn().mockRejectedValue(new ModelEndpointError(401, 'Bad Key'));
    await expect(
      withSameModelRetry(fn, { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20, sleep: async () => undefined }),
    ).rejects.toThrow('Bad Key');
    expect(fn).toHaveBeenCalledTimes(1);

    const overflow = vi.fn().mockRejectedValue(new ModelEndpointError(400, 'maximum context length exceeded'));
    await expect(
      withSameModelRetry(overflow, { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20, sleep: async () => undefined }),
    ).rejects.toThrow('maximum context length');
    expect(overflow).toHaveBeenCalledTimes(1);
  });

  it('aborts immediately during retry sleep when user stops', async () => {
    const controller = new AbortController();
    const pending = sleepWithAbort(30_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('defaults to 5 automatic retries and retries internal fetch AbortError / TimeoutError when user did not stop', async () => {
    expect(DEFAULT_AGENT_RETRY_OPTIONS.maxRetries).toBe(5);
    expect(classifyModelError(new DOMException('The user aborted a request.', 'AbortError'), { userAborted: false })).toMatchObject({
      kind: 'network_or_stream_drop',
      retryable: true,
    });
    expect(classifyModelError(new DOMException('已停止生成', 'AbortError'), { userAborted: true })).toMatchObject({
      kind: 'aborted_or_policy',
      retryable: false,
    });

    const controller = new AbortController();
    let calls = 0;
    const attempts: number[] = [];
    const result = await withSameModelRetry(
      async () => {
        calls += 1;
        if (calls <= 5) {
          // Simulate 5 consecutive timeouts / internal fetch stream aborts while user signal is NOT aborted
          throw calls % 2 === 1
            ? new StreamIdleTimeoutError(60_000)
            : new DOMException('The user aborted a request.', 'AbortError');
        }
        return 'recovered-on-6th-attempt';
      },
      {
        signal: controller.signal,
        baseDelayMs: 5,
        maxDelayMs: 20,
        sleep: async () => undefined,
        onRetryScheduled: (ev) => attempts.push(ev.attempt),
      },
    );
    expect(result).toBe('recovered-on-6th-attempt');
    expect(calls).toBe(6);
    expect(attempts).toEqual([1, 2, 3, 4, 5]);
  });
});
