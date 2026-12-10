/**
 * pi model adapter — maps a Walkthrough Lens `ModelProfile` onto the pi-ai `Model`
 * shape and implements a pi `StreamFn` on top of the existing Background model
 * proxy. Every HTTP request still originates from the Service Worker; the API key
 * never leaves `modelProxy.ts`. Nothing here imports a pi provider SDK.
 */
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  ImageContent,
  Message,
  Model,
  StopReason,
  TextContent,
  ThinkingLevel,
  Tool,
  ToolCall,
  TranscriptContext,
  Usage,
} from '@earendil-works/pi-ai';
import {
  withSameModelRetry,
  type RetryScheduledEvent,
  type SameModelRetryOptions,
} from '../background/agentResilience';
import { ModelEndpointError, sanitizeModelErrorDetail } from '../background/modelProxy';
import { consumeWorkbenchSse } from '../background/workbenchSse';
import { resolveModelContextWindow } from './tokenEstimator';
import { DEFAULT_MAX_OUTPUT_TOKENS, type ModelProfile, type ModelThinkingDepth } from '../types/schema';

export const PI_PROVIDER = 'walkthrough' as const;

let geminiTurnSeq = 0;
const geminiThoughtSignatures = new Map<string, string>();
const REPLAY_REASONING_MODELS = /deepseek-reasoner|deepseek-r1|glm-4\.5|glm-4\.6|glm-5|kimi-k2/i;

function shouldReplayReasoning(profile: ModelProfile): boolean {
  return (
    REPLAY_REASONING_MODELS.test(profile.modelId) ||
    (profile.thinkingDepth !== undefined && profile.thinkingDepth !== 'off')
  );
}

function isStreamUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = 'status' in error && typeof error.status === 'number' ? error.status : undefined;
  const statusOk = status === undefined || status === 400 || status === 422 || status === 501;
  return (
    statusOk &&
    /\bstream(?:ing)?\b[^。\n]{0,80}(unsupported|not supported|not (?:allowed|available))|(?:unsupported|not supported|unknown|unrecognized)[^。\n]{0,80}\bstream(?:ing)?\b/iu.test(
      error.message,
    )
  );
}

function extractBodyError(raw: unknown): { message: string; status?: number } | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const err = (raw as { error?: unknown }).error;
  if (!err) return undefined;
  if (typeof err === 'string' && err.trim()) return { message: err.trim() };
  if (typeof err === 'object' && err !== null && !Array.isArray(err)) {
    const rec = err as Record<string, unknown>;
    const rawCode = rec.status ?? rec.code;
    const numericCode =
      typeof rawCode === 'number' && Number.isInteger(rawCode) && rawCode >= 400 && rawCode <= 599
        ? rawCode
        : typeof rawCode === 'string' && /^[45]\d{2}$/.test(rawCode.trim())
          ? Number(rawCode.trim())
          : undefined;
    for (const key of ['message', 'detail']) {
      if (typeof rec[key] === 'string' && rec[key].trim()) {
        return { message: rec[key].trim(), ...(numericCode !== undefined ? { status: numericCode } : {}) };
      }
    }
    return {
      message: '模型服务返回了错误响应',
      ...(numericCode !== undefined ? { status: numericCode } : {}),
    };
  }
  return { message: '模型服务返回了错误响应' };
}

function toBodyEndpointError(bodyError: { message: string; status?: number }, target: ModelProfile): Error {
  const sanitized = sanitizeModelErrorDetail(bodyError.message, target);
  return bodyError.status !== undefined
    ? new ModelEndpointError(bodyError.status, sanitized)
    : new Error(sanitized);
}

export interface WorkbenchStreamDeps {
  /** Non-streaming completion (returns the parsed provider JSON). */
  request(profile: ModelProfile, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /** Streaming completion returning the raw SSE `Response`; optional. */
  stream?(profile: ModelProfile, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response>;
  /** Optional same-model retry policy for transient upstream errors (429/5xx/network/stream drop). */
  retry?: Omit<SameModelRetryOptions, 'signal' | 'onRetryScheduled'>;
  /** Optional SSE chunk idle timeout (ms). */
  streamIdleTimeoutMs?: number;
  /** Invoked whenever a same-model retry delay is scheduled so the UI can show live retry status. */
  onRetryScheduled?: (event: RetryScheduledEvent & { resetPartial: boolean }) => void;
}

/** A video attachment for the current turn (GLM `video_url` / Gemini file URI). */
export interface WalkthroughTranscript extends TranscriptContext {
  videoUrl?: string;
  videoUri?: string;
  videoMimeType?: string;
}

const zeroUsage = (): Usage => ({
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function extractProviderUsage(raw: unknown, protocol: ModelProfile['protocol']): Usage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return zeroUsage();
  const root = raw as Record<string, unknown>;
  if (protocol === 'google_gemini') {
    const meta = root.usageMetadata;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return zeroUsage();
    const rec = meta as Record<string, unknown>;
    const input = nonNegativeInt(rec.promptTokenCount);
    const candidates = nonNegativeInt(rec.candidatesTokenCount);
    const thoughts = nonNegativeInt(rec.thoughtsTokenCount);
    const output = candidates + thoughts;
    const cacheRead = nonNegativeInt(rec.cachedContentTokenCount);
    const totalTokens = nonNegativeInt(rec.totalTokenCount) || input + output;
    return {
      input,
      output,
      cacheRead,
      cacheWrite: 0,
      totalTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
  }
  const rawUsage = root.usage;
  if (!rawUsage || typeof rawUsage !== 'object' || Array.isArray(rawUsage)) return zeroUsage();
  const rec = rawUsage as Record<string, unknown>;
  const input = nonNegativeInt(rec.prompt_tokens ?? rec.input_tokens);
  const output = nonNegativeInt(rec.completion_tokens ?? rec.output_tokens);
  const promptDetails =
    rec.prompt_tokens_details && typeof rec.prompt_tokens_details === 'object' && !Array.isArray(rec.prompt_tokens_details)
      ? (rec.prompt_tokens_details as Record<string, unknown>)
      : undefined;
  const cacheRead = nonNegativeInt(
    promptDetails?.cached_tokens ?? rec.prompt_cache_hit_tokens ?? rec.cache_read_input_tokens,
  );
  const cacheWrite = nonNegativeInt(rec.cache_creation_input_tokens ?? promptDetails?.cache_write_tokens);
  const totalTokens = nonNegativeInt(rec.total_tokens) || input + output;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function toPiModel(profile: ModelProfile): Model<Api> {
  const image = profile.capabilities.maxImagesPerTurn > 0;
  return bindProfile({
    id: profile.modelId,
    name: profile.profileName,
    api: 'walkthrough-' + profile.protocol,
    provider: PI_PROVIDER,
    baseUrl: profile.baseUrl,
    input: image ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: resolveModelContextWindow(profile),
    maxTokens: profile.capabilities.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
  } as Model<Api>, profile);
}

/** Profiles behind derived models, so the stream function can resolve the target without threading it through pi. */
const profileForModel = new WeakMap<Model<Api>, ModelProfile>();

/**
 * Maps the saved Default/Off/Low/Medium/High depth onto the pi thinking level.
 * pi's agent-level ThinkingLevel has no 'off' tier (that lives on ModelThinkingLevel and
 * is applied to the request body by modelProxy.completionBody), so 'off' maps to 'minimal'.
 */
export function toThinkingLevel(depth: ModelThinkingDepth | undefined): ThinkingLevel {
  switch (depth) {
    case 'off': return 'minimal';
    case 'low': return 'low';
    case 'medium': return 'medium';
    case 'high': return 'high';
    default: return 'medium';
  }
}

function textContent(content: string | Array<TextContent | ImageContent>): Array<TextContent | ImageContent> {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : content;
}

async function blobDataUrl(image: ImageContent): Promise<string> {
  return 'data:' + image.mimeType + ';base64,' + image.data;
}

function assistantParts(message: Extract<Message, { role: 'assistant' }>): Array<TextContent | ToolCall> {
  // Thinking is not replayed: the Background proxy stores no reasoning signature, and
  // several OpenAI-compatible gateways reject assistant reasoning_content on replay.
  return message.content.filter((block): block is TextContent | ToolCall => block.type !== 'thinking');
}

async function openAiMessages(
  profile: ModelProfile,
  context: WalkthroughTranscript,
  admit: () => boolean,
): Promise<Array<Record<string, unknown>>> {
  const replayReasoning = shouldReplayReasoning(profile);
  const strictToolReasoningModel = REPLAY_REASONING_MODELS.test(profile.modelId);
  let lastUserIndex = -1;
  for (let i = context.messages.length - 1; i >= 0; i -= 1) {
    if (context.messages[i]?.role === 'user') {
      lastUserIndex = i;
      break;
    }
  }

  const messages: Array<Record<string, unknown>> = [];
  for (let msgIndex = 0; msgIndex < context.messages.length; msgIndex += 1) {
    const message = context.messages[msgIndex]!;
    if (message.role === 'system') {
      messages.push({ role: 'system', content: typeof message.content === 'string' ? message.content : message.content.map((p) => p.text).join('\n') });
    } else if (message.role === 'user') {
      const parts = textContent(message.content);
      const content: Array<Record<string, unknown>> = [];
      for (const part of parts) {
        if (part.type === 'text') content.push({ type: 'text', text: part.text });
        else if (admit()) content.push({ type: 'image_url', image_url: { url: await blobDataUrl(part) } });
      }
      if (context.videoUrl) content.push({ type: 'video_url', video_url: { url: context.videoUrl } });
      messages.push({ role: 'user', content });
    } else if (message.role === 'assistant') {
      const parts = assistantParts(message);
      const calls = parts.filter((b): b is ToolCall => b.type === 'toolCall');
      const text = parts.filter((b): b is TextContent => b.type === 'text').map((b) => b.text).join('');
      const isActiveTurn = msgIndex > lastUserIndex;
      // Protocol-aware reasoning replay:
      // - Active user turn's tool-calling chain: always replay when reasoning is enabled;
      // - Completed earlier user turns: strip reasoning on completed text turns across all models,
      //   and only retain historical tool-call reasoning for strict providers (DeepSeek/GLM/Kimi).
      const includeReasoning =
        replayReasoning && (isActiveTurn || (strictToolReasoningModel && calls.length > 0));
      const thinkingText = includeReasoning
        ? message.content
            .filter((b): b is Extract<AssistantMessage['content'][number], { type: 'thinking' }> => b.type === 'thinking')
            .map((b) => b.thinking)
            .join('')
        : '';
      messages.push({
        role: 'assistant',
        content: text || null,
        ...(thinkingText ? { reasoning_content: thinkingText } : {}),
        ...(calls.length ? { tool_calls: calls.map((call) => ({
          id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })) } : {}),
      });
    } else {
      messages.push({
        role: 'tool', tool_call_id: message.toolCallId,
        content: message.content.map((part) => part.type === 'text' ? part.text : '').join(''),
      });
      // OpenAI-compatible tool messages cannot carry images. An extracted frame
      // returned by request_extra_frame rides in as a follow-up user turn with the
      // same tool_call_id so the model genuinely sees it on the next round.
      const images = message.content.filter((part) => part.type === 'image');
      if (images.length > 0) {
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: `工具 ${message.toolName}（tool_call_id=${message.toolCallId}）返回的截图：` },
          ...await Promise.all(images.filter(() => admit()).map(async (image) => ({ type: 'image_url', image_url: { url: await blobDataUrl(image) } }))),
          ],
        });
      }
    }
  }
  return messages;
}

function geminiParts(content: string | Array<TextContent | ImageContent>, admit: () => boolean): Array<Record<string, unknown>> {
  return textContent(content).flatMap((part): Array<Record<string, unknown>> => part.type === 'text'
    ? [{ text: part.text }]
    : admit() ? [{ inline_data: { mime_type: part.mimeType, data: part.data } }] : []);
}

function pushGeminiTurn(
  contents: Array<Record<string, unknown>>,
  role: 'user' | 'model',
  parts: Array<Record<string, unknown>>,
): void {
  if (parts.length === 0) return;
  const previous = contents.at(-1);
  if (role === 'user' && previous?.role === 'user' && Array.isArray(previous.parts)) {
    previous.parts.push(...parts);
    return;
  }
  contents.push({ role, parts });
}

async function geminiContents(context: WalkthroughTranscript, admit: () => boolean): Promise<Array<Record<string, unknown>>> {
  const contents: Array<Record<string, unknown>> = [];
  for (const message of context.messages) {
    if (message.role === 'system') continue; // carried by systemInstruction
    if (message.role === 'user') {
      const parts: Array<Record<string, unknown>> = [...geminiParts(message.content, admit)];
      if (context.videoUri) parts.push({ file_data: { mime_type: context.videoMimeType || 'video/mp4', file_uri: context.videoUri } });
      else if (context.videoUrl) parts.push({ file_data: { mime_type: context.videoMimeType || 'video/mp4', file_uri: context.videoUrl } });
      pushGeminiTurn(contents, 'user', parts);
    } else if (message.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      for (const block of assistantParts(message)) {
        if (block.type === 'text') parts.push({ text: block.text });
        else {
          const signature = block.id ? geminiThoughtSignatures.get(block.id) : undefined;
          parts.push({
            functionCall: { name: block.name, args: block.arguments },
            ...(signature ? { thoughtSignature: signature } : {}),
          });
        }
      }
      pushGeminiTurn(contents, 'model', parts);
    } else {
      const responseParts: Array<Record<string, unknown>> = [{
        functionResponse: { name: message.toolName, response: { content: message.content.map((p) => p.type === 'text' ? p.text : '').join('') } },
      }];
      const images = message.content.filter((part) => part.type === 'image');
      if (images.length > 0) {
        responseParts.push(
          { text: `工具 ${message.toolName} 返回的截图：` },
          ...images.filter(() => admit()).map((image) => ({ inline_data: { mime_type: image.mimeType, data: image.data } })),
        );
      }
      pushGeminiTurn(contents, 'user', responseParts);
    }
  }
  return contents;
}

function systemPromptOf(context: WalkthroughTranscript): string {
  return context.messages
    .filter((m): m is Extract<Message, { role: 'system' }> => m.role === 'system')
    .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text).join('\n')))
    .join('\n\n');
}

function toolsOf(context: WalkthroughTranscript): Tool[] {
  const declared = new Map<string, Tool>();
  for (const message of context.messages) {
    if (message.role !== 'system') continue;
    for (const tool of message.toolsAdded ?? []) declared.set(tool.name, tool);
    for (const ref of message.toolsRemoved ?? []) declared.delete(ref.name);
  }
  return [...declared.values()];
}

function toolDeclarations(profile: ModelProfile, tools: Tool[]): Record<string, unknown> {
  if (tools.length === 0) return {};
  if (profile.protocol === 'google_gemini') {
    return { tools: [{ function_declarations: tools.map((tool) => ({ name: tool.name, description: tool.description, parametersJsonSchema: tool.parameters })) }] };
  }
  return {
    tools: tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
    tool_choice: 'auto',
  };
}

export async function buildStreamBody(profile: ModelProfile, context: WalkthroughTranscript): Promise<Record<string, unknown>> {
  const tools = toolsOf(context);
  // GLM cannot mix video and images in one request: video wins, images are dropped.
  const glmExclusive = profile.capabilities.supportsNativeVideo === 'public_video_url' && Boolean(context.videoUrl);
  const effective: WalkthroughTranscript = glmExclusive
    ? { ...context, messages: context.messages.map((m) => m.role === 'user'
        ? { ...m, content: textContent(m.content).filter((p) => p.type === 'text') }
        : m) }
    : context;
  // The profile's per-turn image cap is enforced where images become wire parts
  // (user turns and tool-result frames alike); overflow is dropped from this request only.
  let imageBudget = profile.capabilities.maxImagesPerTurn;
  const admit = (): boolean => (imageBudget > 0 ? (imageBudget -= 1, true) : false);
  if (profile.protocol === 'google_gemini') {
    const system = systemPromptOf(effective);
    return {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: await geminiContents(effective, admit),
      ...toolDeclarations(profile, tools),
    };
  }
  const messages = await openAiMessages(profile, effective, admit);
  return { messages, ...toolDeclarations(profile, tools) };
}

const stopReasonOf = (finish: string | null | undefined): StopReason => {
  switch (finish) {
    case 'tool_calls': case 'function_call': return 'toolUse';
    case 'length': case 'max_tokens': case 'MAX_TOKENS': return 'length';
    default: return 'stop';
  }
};

interface PartialState {
  message: AssistantMessage;
  contentIndex: number;
}

function emptyAssistant(model: Model<Api>, timestamp: number): AssistantMessage {
  return {
    role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
    usage: zeroUsage(), stopReason: 'pending', timestamp,
  };
}

function findIndex(state: PartialState, type: 'text' | 'thinking' | 'toolCall', toolId?: string): number {
  if (type === 'toolCall' && toolId) {
    const i = state.message.content.findIndex((b) => b.type === 'toolCall' && b.id === toolId);
    if (i >= 0) return i;
  }
  for (let i = state.message.content.length - 1; i >= 0; i -= 1) {
    const block = state.message.content[i]!;
    if (block.type !== type) continue;
    if (type === 'toolCall' && (block as ToolCall).id !== toolId && toolId) continue;
    // Text and thinking blocks are open until another block starts; a tool call is always closed.
    if (type === 'toolCall') continue;
    return i;
  }
  return -1;
}

/**
 * Builds the pi `StreamFn` over the Background proxy. Per the pi contract it never
 * throws: request failures and aborts are encoded as an `error` event followed by a
 * final assistant message with `stopReason` `error` / `aborted`.
 */
export function createWorkbenchStreamFn(deps: WorkbenchStreamDeps): StreamFn {
  return (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    const target = profileForModel.get(model) ?? syntheticProfile(model);
    void (async () => {
      const startedAt = Date.now();
      const state: PartialState = { message: emptyAssistant(model, startedAt), contentIndex: -1 };
      const signal = options?.signal;
      let body: Record<string, unknown>;
      try {
        signal?.throwIfAborted();
        body = await buildStreamBody(target, context as WalkthroughTranscript);
      } catch (error) {
        fail(stream, model, startedAt, error, signal);
        return;
      }
      const push = (event: AssistantMessageEvent) => stream.push(event);
      const emit = (update: { type: 'text_delta' | 'reasoning_delta'; delta: string }) => {
        const type = update.type === 'text_delta' ? 'text' : 'thinking';
        let index = findIndex(state, type);
        if (index < 0) {
          index = state.message.content.length;
          state.message.content.push(type === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' });
          push({ type: type === 'text' ? 'text_start' : 'thinking_start', contentIndex: index, partial: state.message });
        }
        const block = state.message.content[index]!;
        if (type === 'text') (block as { text: string }).text += update.delta;
        else (block as unknown as { thinking: string }).thinking += update.delta;
        push({ type: type === 'text' ? 'text_delta' : 'thinking_delta', contentIndex: index, delta: update.delta, partial: state.message });
      };
      try {
        signal?.throwIfAborted();
        // pi protocol: a successful stream emits `start` before any partial update; setup
        // failures (body build, pre-abort) terminate with `error` without a `start`.
        push({ type: 'start', partial: state.message });
        const executeOnce = async (): Promise<unknown> => {
          state.message.content = [];
          state.contentIndex = -1;
          if (deps.stream) {
            let response: Response | undefined;
            try {
              response = await deps.stream(target, body, signal);
            } catch (streamError) {
              signal?.throwIfAborted();
              if (!isStreamUnsupportedError(streamError)) throw streamError;
              return deps.request(target, body, signal);
            }
            if (response) {
              signal?.throwIfAborted();
              const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
              if (contentType === 'application/json') {
                let jsonRaw: unknown;
                try {
                  jsonRaw = await response.json();
                } catch (parseErr) {
                  signal?.throwIfAborted();
                  throw new Error('读取模型服务响应失败，请检查网络后重试', { cause: parseErr });
                }
                const bodyError = extractBodyError(jsonRaw);
                if (bodyError) {
                  if (isStreamUnsupportedError(new Error(bodyError.message))) {
                    return deps.request(target, body, signal);
                  }
                  throw toBodyEndpointError(bodyError, target);
                }
                return jsonRaw;
              }
              const sseRaw = await consumeWorkbenchSse(
                response,
                target.protocol,
                (update) => {
                  if (update.type === 'text_delta' || update.type === 'reasoning_delta') emit(update);
                },
                signal,
                (detail) => sanitizeModelErrorDetail(detail, target),
                deps.streamIdleTimeoutMs ? { idleTimeoutMs: deps.streamIdleTimeoutMs } : undefined,
              );
              if (target.protocol === 'google_gemini') {
                const candidate = (sseRaw as { candidates?: Array<{ finishReason?: string; content?: { parts?: unknown[] } }> })?.candidates?.[0];
                if (
                  (candidate?.finishReason === 'MALFORMED_FUNCTION_CALL' || candidate?.finishReason === 'OTHER') &&
                  (!candidate.content?.parts || candidate.content.parts.length === 0)
                ) {
                  throw new Error('上游模型返回了异常终止信号（MALFORMED_FUNCTION_CALL/OTHER），请重试');
                }
              }
              return sseRaw;
            }
          }
          const jsonRaw = await deps.request(target, body, signal);
          signal?.throwIfAborted();
          const bodyError = extractBodyError(jsonRaw);
          if (bodyError) {
            throw toBodyEndpointError(bodyError, target);
          }
          return jsonRaw;
        };

        const raw = deps.retry
          ? await withSameModelRetry(() => executeOnce(), {
              ...deps.retry,
              signal,
              onRetryScheduled: (retryEvent) => {
                const hadPartial = state.message.content.length > 0;
                state.message.content = [];
                state.contentIndex = -1;
                deps.onRetryScheduled?.({ ...retryEvent, resetPartial: hadPartial });
              },
            })
          : await executeOnce();
        // Both paths: replay aggregated tool calls (with full arguments) as toolcall_end
        // so pi's loop sees them as executable toolCall blocks, then finish.
        for (const call of extractOpenAiToolCalls(raw)) {
          const toolCall: ToolCall = {
            type: 'toolCall',
            id: call.id || `call-${++geminiTurnSeq}`,
            name: call.function.name,
            arguments: parseToolArgs(call.function.arguments),
          };
          const existing = state.message.content.findIndex((b) => b.type === 'toolCall' && b.id === toolCall.id);
          if (existing >= 0) state.message.content[existing] = toolCall;
          else state.message.content.push(toolCall);
          push({ type: 'toolcall_end', contentIndex: existing >= 0 ? existing : state.message.content.length - 1, toolCall, partial: state.message });
        }
        const finished = finishAssistant(state.message, raw, target.protocol, ++geminiTurnSeq);
        if (target.protocol === 'google_gemini') {
          for (const [idx, block] of finished.content.entries()) {
            if (block.type === 'toolCall') {
              push({ type: 'toolcall_end', contentIndex: idx, toolCall: block, partial: finished });
            }
          }
        }
        stream.push({ type: 'done', reason: finished.stopReason as 'stop' | 'length' | 'toolUse', message: finished });
        stream.end(finished);
      } catch (error) {
        fail(stream, model, startedAt, error, signal);
      }
    })();
    return stream;
  };
}

/** Registers the profile a model was derived from so the stream function can resolve it without threading it through pi. */
export function bindProfile(model: Model<Api>, profile: ModelProfile): Model<Api> {
  profileForModel.set(model, profile);
  return model;
}

function syntheticProfile(model: Model<Api>): ModelProfile {
  const protocol = (model.api.startsWith('walkthrough-') ? model.api.slice('walkthrough-'.length) : 'openai_compatible') as ModelProfile['protocol'];
  return {
    id: 'pi-adapter', profileName: model.name, protocol, baseUrl: model.baseUrl, modelId: model.id,
    customHeaders: {}, extraBody: {}, builtIn: false, capabilities: { supportsNativeVideo: 'none', supportsMixedVideoAndImage: false, supportsMultiImage: model.input.includes('image'), maxImagesPerTurn: model.input.includes('image') ? 8 : 0, supportsNativeAudio: false, supportsStructuredOutput: 'prompt_fallback', supportsToolCalling: true, maxPayloadMB: 20 },
  };
}

export function parseToolArgs(raw: string): ToolCall['arguments'] {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const tryObject = (candidate: string): ToolCall['arguments'] | undefined => {
    const value: unknown = JSON.parse(candidate);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as ToolCall['arguments'])
      : undefined;
  };
  try {
    return tryObject(trimmed) ?? { __wlParseError: '工具参数必须是 JSON 对象，请重新输出合法 JSON' };
  } catch {
    const unfenced = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .replace(/,\s*([}\]])/g, '$1')
      .trim();
    try {
      return tryObject(unfenced) ?? { __wlParseError: '工具参数必须是 JSON 对象，请重新输出合法 JSON' };
    } catch {
      return { __wlParseError: '工具参数 JSON 格式不完整，请重新输出合法 JSON' };
    }
  }
}

function extractOpenAiToolCalls(raw: unknown): Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> {
  const choices = (raw as { choices?: Array<{ message?: { tool_calls?: unknown } }> })?.choices ?? [];
  const calls = choices[0]?.message?.tool_calls;
  return Array.isArray(calls) ? calls as never[] : [];
}

function finishAssistant(
  partial: AssistantMessage,
  raw: unknown,
  protocol: ModelProfile['protocol'],
  turnSeq: number,
): AssistantMessage {
  const timestamp = partial.timestamp;
  const usage = extractProviderUsage(raw, protocol);
  if (protocol === 'google_gemini') {
    const candidate = (raw as { candidates?: Array<{ content?: { parts?: unknown }; finishReason?: string }> })?.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts as Array<Record<string, unknown>> : [];
    const content: AssistantMessage['content'] = [];
    for (const [partIdx, part] of parts.entries()) {
      if (part.thought === true && typeof part.text === 'string') {
        content.push({ type: 'thinking', thinking: part.text });
      } else if (typeof part.text === 'string' && part.thought !== true) {
        content.push({ type: 'text', text: part.text });
      } else if (typeof part.thought === 'string') {
        content.push({ type: 'thinking', thinking: part.thought });
      } else if (part.functionCall) {
        const fn = part.functionCall as { id?: unknown; name?: string; args?: unknown; thoughtSignature?: unknown };
        if (typeof fn.name === 'string') {
          const callId = typeof fn.id === 'string' && fn.id ? fn.id : `gemini-call-${turnSeq}-${partIdx}`;
          const signature = typeof part.thoughtSignature === 'string'
            ? part.thoughtSignature
            : typeof fn.thoughtSignature === 'string'
              ? fn.thoughtSignature
              : undefined;
          if (signature) {
            if (geminiThoughtSignatures.size > 200) geminiThoughtSignatures.clear();
            geminiThoughtSignatures.set(callId, signature);
          }
          const args = fn.args && typeof fn.args === 'object' && !Array.isArray(fn.args)
            ? (fn.args as ToolCall['arguments'])
            : parseToolArgs(typeof fn.args === 'string' ? fn.args : '{}');
          content.push({ type: 'toolCall', id: callId, name: fn.name, arguments: args });
        }
      }
    }
    const merged: AssistantMessage['content'] = partial.content.length > 0
      ? [
          ...partial.content,
          ...content.filter(
            (block): block is ToolCall =>
              block.type === 'toolCall' &&
              !partial.content.some(
                (existing) => existing.type === 'toolCall' && existing.id === block.id,
              ),
          ),
        ]
      : content;
    return withToolStop({ ...partial, content: merged, usage, stopReason: geminiStop(candidate?.finishReason), timestamp });
  }
  const message = (raw as { choices?: Array<{ finish_reason?: string | null; message?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown } }> })?.choices?.[0];
  const text = typeof message?.message?.content === 'string' ? message.message.content : '';
  const reasoning = typeof message?.message?.reasoning_content === 'string' ? message.message.reasoning_content : '';
  const fallbackContent: AssistantMessage['content'] = [];
  if (reasoning) fallbackContent.push({ type: 'thinking', thinking: reasoning });
  if (text) fallbackContent.push({ type: 'text', text });
  const content: AssistantMessage['content'] = partial.content.length
    ? partial.content
    : fallbackContent;
  return withToolStop({ ...partial, content, usage, stopReason: stopReasonOf(message?.finish_reason), timestamp });
}

/**
 * A reply that carries tool calls is `toolUse` regardless of how the gateway spelled
 * `finish_reason` (some report "stop" after tool calls). The tool calls decide the loop;
 * reporting stop here would silently drop the model's requested tool executions.
 */
function withToolStop(message: AssistantMessage): AssistantMessage {
  if (message.stopReason === 'toolUse' || message.stopReason === 'error' || message.stopReason === 'aborted') return message;
  return message.content.some((block) => block.type === 'toolCall') ? { ...message, stopReason: 'toolUse' } : message;
}

function geminiStop(reason: string | undefined): StopReason {
  switch (reason) {
    case 'STOP': return 'stop';
    case 'MAX_TOKENS': return 'length';
    // Safety, recitation and other non-completion finishes are not clean stops: the
    // model did not finish its answer, so surface an error rather than an empty success.
    case 'MALFORMED_FUNCTION_CALL': case 'UNEXPECTED_TOOL_CALL':
    case 'SAFETY': case 'RECITATION': case 'PROHIBITED_CONTENT': case 'BLOCKLIST':
    case 'SPII': case 'OTHER':
      return 'error';
    default: return 'stop';
  }
}

/** Prefix that carries an endpoint HTTP status through the assistant errorMessage. */
const STATUS_PREFIX = /^\[HTTP (\d{3})\] /;

export function encodeEndpointStatus(status: number | undefined, message: string): string {
  return status === undefined ? message : `[HTTP ${status}] ${message}`;
}

/** Recovers the HTTP status a StreamFn encoded into an assistant errorMessage. */
export function decodeEndpointStatus(message: string): { status?: number; message: string } {
  const match = STATUS_PREFIX.exec(message);
  return match ? { status: Number(match[1]), message: message.slice(match[0].length) } : { message };
}

function fail(stream: ReturnType<typeof createAssistantMessageEventStream>, model: Model<Api>, startedAt: number, error: unknown, signal?: AbortSignal) {
  const aborted = signal?.aborted === true;
  const status = typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
  const message: AssistantMessage = {
    ...emptyAssistant(model, startedAt),
    stopReason: aborted ? 'aborted' : 'error',
    errorMessage: aborted ? undefined : encodeEndpointStatus(status, error instanceof Error ? error.message : String(error)),
  };
  stream.push({ type: 'error', reason: aborted ? 'aborted' : 'error', error: message });
  stream.end(message);
}
