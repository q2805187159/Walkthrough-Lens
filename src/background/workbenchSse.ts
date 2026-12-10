import { z } from 'zod';
import type { WorkbenchStreamUpdate } from '../shared/workbenchStreamProtocol';
import type { ModelProfile } from '../types/schema';
import { StreamIdleTimeoutError } from './agentResilience';
import { ModelEndpointError, sanitizeModelErrorDetail } from './modelProxy';

const record = z.record(z.string(), z.unknown());
const OpenAiToolCallDeltaSchema = z.object({
  index: z.number().int().nonnegative().nullish(),
  id: z.string().nullish(),
  type: z.string().nullish(),
  function: z.object({
    name: z.string().nullish(),
    arguments: z.string().nullish(),
  }).nullish(),
});
const OpenAiDeltaSchema = z.object({
  content: z.string().nullish(),
  reasoning_content: z.string().nullish(),
  reasoning: z.string().nullish(),
  tool_calls: z.array(OpenAiToolCallDeltaSchema).nullish(),
});
const openAiEvent = z.object({
  choices: z.array(z.object({
    delta: OpenAiDeltaSchema.nullish(),
    finish_reason: z.string().nullish(),
  })).nullish(),
  usage: record.nullish(),
});
const geminiEvent = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(record).nullish() }).nullish(),
    finishReason: z.string().nullish(),
  })).nullish(),
  usageMetadata: record.nullish(),
});
type Emit = (update: WorkbenchStreamUpdate) => void;

function mergeToolName(existing: string, chunk: string): string {
  if (!chunk) return existing;
  if (!existing) return chunk;
  if (chunk === existing) return existing;
  if (chunk.startsWith(existing)) return chunk;
  if (existing.endsWith(chunk)) return existing;
  return existing + chunk;
}

interface InlineThinkState {
  inInlineThink: boolean;
  tagBuffer: string;
}

function trailingTagPrefixLength(text: string, tag: string): number {
  const max = Math.min(text.length, tag.length - 1);
  for (let len = max; len > 0; len -= 1) {
    if (text.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

function consumeInlineThink(
  chunk: string,
  state: InlineThinkState,
  onText: (delta: string) => void,
  onReasoning: (delta: string) => void,
): void {
  let buf = state.tagBuffer + chunk;
  state.tagBuffer = '';
  while (buf.length > 0) {
    if (state.inInlineThink) {
      const closeIdx = buf.indexOf('</think>');
      if (closeIdx >= 0) {
        const before = buf.slice(0, closeIdx);
        if (before) onReasoning(before);
        buf = buf.slice(closeIdx + '</think>'.length);
        state.inInlineThink = false;
        continue;
      }
      const hold = trailingTagPrefixLength(buf, '</think>');
      const emitPart = buf.slice(0, buf.length - hold);
      if (emitPart) onReasoning(emitPart);
      state.tagBuffer = buf.slice(buf.length - hold);
      return;
    }
    const openIdx = buf.indexOf('<think>');
    if (openIdx >= 0) {
      const before = buf.slice(0, openIdx);
      if (before) onText(before);
      buf = buf.slice(openIdx + '<think>'.length);
      state.inInlineThink = true;
      continue;
    }
    const hold = trailingTagPrefixLength(buf, '<think>');
    const emitPart = buf.slice(0, buf.length - hold);
    if (emitPart) onText(emitPart);
    state.tagBuffer = buf.slice(buf.length - hold);
    return;
  }
}

function flushInlineThink(
  state: InlineThinkState,
  onText: (delta: string) => void,
  onReasoning: (delta: string) => void,
): void {
  if (!state.tagBuffer) return;
  const remaining = state.tagBuffer;
  state.tagBuffer = '';
  if (state.inInlineThink) onReasoning(remaining);
  else onText(remaining);
}

function eventData(event: string): string {
  return event.split(/\r\n|\n|\r/)
    .filter((line) => line === 'data' || line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /u, ''))
    .join('\n');
}

export interface ConsumeSseOptions {
  /** Maximum silent gap (ms) between consecutive SSE chunks before declaring the stream stalled. */
  idleTimeoutMs?: number;
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number | undefined,
  signal?: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!idleTimeoutMs || idleTimeoutMs <= 0) return reader.read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new StreamIdleTimeoutError(idleTimeoutMs));
      void reader.cancel().catch(() => undefined);
    }, idleTimeoutMs);
  });
  try {
    const result = await Promise.race([reader.read(), timeoutPromise]);
    if (timedOut) throw new StreamIdleTimeoutError(idleTimeoutMs);
    return result;
  } catch (error) {
    if (timedOut) throw new StreamIdleTimeoutError(idleTimeoutMs);
    signal?.throwIfAborted();
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function* readSse(
  response: Response,
  signal?: AbortSignal,
  idleTimeoutMs?: number,
): AsyncGenerator<string> {
  signal?.throwIfAborted();
  if (!response.body) throw new Error('模型服务没有返回流式内容');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  // A solitary CR at the end of a chunk may be the first byte of CRLF.
  const boundary = /(?:\r\n|\n|\r(?!\n))(?:\r\n|\n|\r(?!\n))/u;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  let buffer = '';

  try {
    while (true) {
      const chunk = await readChunkWithIdleTimeout(reader, idleTimeoutMs, signal);
      signal?.throwIfAborted();
      if (chunk.done) {
        buffer += decoder.decode();
        const data = eventData(buffer);
        if (data) yield data;
        return;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      let match = boundary.exec(buffer);
      while (match && match.index + match[0].length <= buffer.length
        && !(match[0].endsWith('\r') && match.index + match[0].length === buffer.length)) {
        const data = eventData(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
        if (data) yield data;
        match = boundary.exec(buffer);
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function parseEvent(raw: string, sanitizeError: (detail: string) => string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('模型服务返回了无效的流式数据');
  }
  const parsed = record.safeParse(value);
  if (parsed.success && parsed.data.error) {
    const providerError = parsed.data.error;
    const detail = typeof providerError === 'string'
      ? providerError
      : record.safeParse(providerError).success
        ? extractErrorMessage(providerError as Record<string, unknown>)
        : '';
    throw new Error(detail ? sanitizeError(detail) : '模型服务中断了流式响应');
  }
  return value;
}

function extractErrorMessage(error: Record<string, unknown>): string {
  for (const key of ['message', 'detail']) {
    if (typeof error[key] === 'string') return error[key];
  }
  return '模型服务中断了流式响应';
}

function emitText(emit: Emit, type: 'text_delta' | 'reasoning_delta', delta: unknown) {
  if (typeof delta === 'string' && delta.length) emit({ type, delta });
}

async function collectOpenAi(events: AsyncIterable<string>, emit: Emit, sanitizeError: (detail: string) => string): Promise<unknown> {
  let finished = false;
  let finishReason: string | undefined;
  let content = '';
  let reasoning = '';
  let usage: Record<string, unknown> | undefined;
  const thinkState: InlineThinkState = { inInlineThink: false, tagBuffer: '' };
  const calls = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();

  const pushText = (delta: string) => {
    content += delta;
    emitText(emit, 'text_delta', delta);
  };
  const pushReasoning = (delta: string) => {
    reasoning += delta;
    emitText(emit, 'reasoning_delta', delta);
  };

  for await (const rawEvent of events) {
    const event = rawEvent.trim();
    if (!event) continue;
    if (event === '[DONE]') {
      finished = true;
      break;
    }
    if (!event.startsWith('{') && !event.startsWith('[')) continue;
    const parsed = openAiEvent.safeParse(parseEvent(event, sanitizeError));
    if (!parsed.success) continue;
    if (parsed.data.usage) {
      usage = parsed.data.usage;
    }
    const choice = parsed.data.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
      finished = true;
    }
    const delta = choice.delta;
    if (!delta) continue;
    const reasoningChunk = delta.reasoning_content ?? delta.reasoning;
    if (reasoningChunk) {
      pushReasoning(reasoningChunk);
    }
    if (delta.content) {
      consumeInlineThink(delta.content, thinkState, pushText, pushReasoning);
    }
    for (const fragment of delta.tool_calls ?? []) {
      const idx = fragment.index ?? (calls.size > 0 ? Math.max(...calls.keys()) : 0);
      const call = calls.get(idx) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (fragment.id) call.id = fragment.id;
      if (fragment.function?.name) {
        call.function.name = mergeToolName(call.function.name, fragment.function.name);
      }
      if (fragment.function?.arguments) call.function.arguments += fragment.function.arguments;
      calls.set(idx, call);
    }
  }

  flushInlineThink(thinkState, pushText, pushReasoning);
  const toolCalls = [...calls.entries()].sort(([left], [right]) => left - right).map(([, call]) => call);
  const hasOutput = content.length > 0 || reasoning.length > 0 || toolCalls.length > 0;
  if (!finished) {
    if (!hasOutput) throw new Error('模型流式响应提前中断');
    finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop';
  }
  return {
    choices: [{
      finish_reason: finishReason ?? null,
      message: {
        role: 'assistant',
        content,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
    }],
    ...(usage ? { usage } : {}),
  };
}

async function collectGemini(events: AsyncIterable<string>, emit: Emit, sanitizeError: (detail: string) => string): Promise<unknown> {
  let finished = false;
  let finishReason: string | undefined;
  let usageMetadata: Record<string, unknown> | undefined;
  const parts: Record<string, unknown>[] = [];
  for await (const rawEvent of events) {
    const event = rawEvent.trim();
    if (!event || event === '[DONE]') {
      if (event === '[DONE]') finished = true;
      continue;
    }
    if (!event.startsWith('{') && !event.startsWith('[')) continue;
    const parsed = geminiEvent.safeParse(parseEvent(event, sanitizeError));
    if (!parsed.success) continue;
    if (parsed.data.usageMetadata) {
      usageMetadata = parsed.data.usageMetadata;
    }
    const candidate = parsed.data.candidates?.[0];
    if (!candidate) continue;
    if (candidate.finishReason) {
      finishReason = candidate.finishReason;
      finished = true;
    }
    for (const part of candidate.content?.parts ?? []) {
      parts.push(part);
      emitText(emit, part.thought === true ? 'reasoning_delta' : 'text_delta', part.text);
    }
  }

  if (!finished) {
    if (parts.length === 0) throw new Error('模型流式响应提前中断');
    finishReason = 'STOP';
  }
  return {
    candidates: [{ finishReason, content: { role: 'model', parts } }],
    ...(usageMetadata ? { usageMetadata } : {}),
  };
}

export function consumeWorkbenchSse(
  response: Response,
  protocol: ModelProfile['protocol'],
  emit: Emit,
  signal?: AbortSignal,
  sanitizeError: (detail: string) => string = (detail) => detail,
  options?: ConsumeSseOptions,
): Promise<unknown> {
  const events = readSse(response, signal, options?.idleTimeoutMs);
  return protocol === 'google_gemini'
    ? collectGemini(events, emit, sanitizeError)
    : collectOpenAi(events, emit, sanitizeError);
}

type RequestOptions = { signal?: AbortSignal };
type RequestBody = Record<string, unknown>;
interface StreamingProxy {
  requestCompletion(profile: ModelProfile, body: RequestBody, options?: RequestOptions): Promise<unknown>;
  streamCompletion(profile: ModelProfile, body: RequestBody, options?: RequestOptions): Promise<Response>;
}

function explicitlyUnsupportedStream(error: unknown): boolean {
  if (!(error instanceof Error) || !('status' in error)) return false;
  return (error.status === 400 || error.status === 422 || error.status === 501)
    && /\bstream(?:ing)?\b[^。\n]{0,80}(unsupported|not supported|not (?:allowed|available))|(?:unsupported|not supported|unknown|unrecognized)[^。\n]{0,80}\bstream(?:ing)?\b/iu.test(error.message);
}

export async function requestWorkbenchStream(
  proxy: StreamingProxy,
  profile: ModelProfile,
  body: RequestBody,
  emit: Emit,
  signal?: AbortSignal,
  allowFallback = true,
): Promise<unknown> {
  let response: Response;
  try {
    response = await proxy.streamCompletion(profile, body, { signal });
  } catch (error) {
    signal?.throwIfAborted();
    if (!allowFallback || !explicitlyUnsupportedStream(error)) throw error;
    return proxy.requestCompletion(profile, body, { signal });
  }

  signal?.throwIfAborted();
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType === 'application/json') {
    const value: unknown = await response.json();
    const envelope = record.safeParse(value);
    const error = envelope.success ? envelope.data.error : undefined;
    if (error) {
      const detail = typeof error === 'string'
        ? error
        : record.safeParse(error).success
          ? extractErrorMessage(error as Record<string, unknown>)
          : '';
      if (detail && explicitlyUnsupportedStream(new ModelEndpointError(400, detail))) {
        if (allowFallback) return proxy.requestCompletion(profile, body, { signal });
      }
      throw new Error(detail ? sanitizeModelErrorDetail(detail, profile) : '模型服务返回了错误响应');
    }
    return value;
  }
  try {
    return await consumeWorkbenchSse(
      response,
      profile.protocol,
      emit,
      signal,
      (detail) => sanitizeModelErrorDetail(detail, profile),
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error('模型服务请求超时，请重试或调整请求超时时间', { cause: error });
    }
    throw error;
  }
}
