import { z } from 'zod';
import { WorkbenchToolCallSchema } from '../ai/workbenchTools';
import type { ModelProfile } from '../types/schema';
import { requestWorkbenchStream } from './workbenchSse';

export interface WorkbenchMedia {
  images: Blob[];
  video?: { blob?: Blob; uri?: string; mimeType?: string };
}

type JsonRecord = Record<string, unknown>;
type SchemaLike<T> = z.ZodType<T>;

export type WorkbenchRequest = (
  profile: ModelProfile,
  body: JsonRecord,
  options?: { signal?: AbortSignal },
) => Promise<unknown>;

export type WorkbenchStreamRequest = (
  profile: ModelProfile,
  body: JsonRecord,
  options?: { signal?: AbortSignal },
) => Promise<Response>;

export interface WorkbenchCompletionOptions {
  signal?: AbortSignal;
  stream?: WorkbenchStreamRequest;
  onDelta?: (delta: { type: 'text_delta' | 'reasoning_delta'; delta: string }) => void;
  /** Receives the normalized upstream finish reason of the response that produced the result. */
  onFinishReason?: (reason: WorkbenchFinishReason | undefined) => void;
  allowStreamFallback?: boolean;
  systemPrompt?: string;
  parseText?: (text: string) => unknown;
}

export interface WorkbenchFollowUpOptions extends WorkbenchCompletionOptions {
  initialPrompt?: string;
  initialMedia?: WorkbenchMedia;
}

export interface WorkbenchToolInvocation {
  id?: string;
  name: string;
  args: unknown;
}

/** Normalized upstream stop reason; `length` / `max_tokens` mean the output was cut off. */
export type WorkbenchFinishReason = 'stop' | 'length' | 'max_tokens' | 'tool_calls' | 'content_filter' | 'other';

export function normalizeFinishReason(raw: unknown, protocol: ModelProfile['protocol']): WorkbenchFinishReason | undefined {
  const response = record(raw);
  const value = protocol === 'google_gemini'
    ? record(records(response?.candidates)[0])?.finishReason
    : record(records(response?.choices)[0])?.finish_reason;
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const normalized = value.toLowerCase();
  if (normalized === 'stop' || normalized === 'length' || normalized === 'max_tokens' || normalized === 'tool_calls' || normalized === 'content_filter') {
    return normalized;
  }
  return 'other';
}

interface NativeToolTurn {
  protocol: ModelProfile['protocol'];
  message: JsonRecord;
  prompt: string;
  media: WorkbenchMedia;
  systemPrompt?: string;
}

export interface WorkbenchToolTurn {
  toolCalls: WorkbenchToolInvocation[];
  content: string;
  finishReason?: WorkbenchFinishReason;
  nativeTurn?: NativeToolTurn;
}

export interface WorkbenchToolResultEntry {
  call: WorkbenchToolInvocation;
  result: JsonRecord;
}

/** A completed assistant round together with the local results of every tool it requested. */
export interface WorkbenchConversationEntry {
  turn: WorkbenchToolTurn;
  results: ReadonlyArray<WorkbenchToolResultEntry>;
}

export type WorkbenchConversationTail =
  | { kind: 'tool_results'; results: ReadonlyArray<WorkbenchToolResultEntry>; note?: string }
  | { kind: 'continue'; prompt?: string };

export const WORKBENCH_CONTINUE_PROMPT = '输出因达到模型 Token 上限而中断。请从中断处紧接继续，勿重复已写入事项或章节。';

/** Thrown by completeWorkbench when every output mode failed on a token-limit truncated response. */
export class WorkbenchTruncatedError extends Error {
  constructor(readonly partialText: string, readonly finishReason: WorkbenchFinishReason, readonly cause_: unknown) {
    super('模型输出在达到 Token 上限时被截断');
    this.name = 'WorkbenchTruncatedError';
  }
}

const record = (value: unknown): JsonRecord | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined;

function records(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.map(record).filter((entry) => entry !== undefined) : [];
}

async function blobDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + btoa(binary);
}

function schemaJson(schema: z.ZodType): JsonRecord {
  return z.toJSONSchema(schema);
}

async function openAiContent(profile: ModelProfile, prompt: string, media: WorkbenchMedia): Promise<JsonRecord[]> {
  const content: JsonRecord[] = [{ type: 'text', text: prompt }];
  const video = profile.capabilities.supportsNativeVideo === 'public_video_url' ? media.video?.uri : undefined;
  if (video) return [...content, { type: 'video_url', video_url: { url: video } }];
  for (const image of media.images) {
    content.push({ type: 'image_url', image_url: { url: await blobDataUrl(image) } });
  }
  return content;
}

async function geminiParts(prompt: string, media: WorkbenchMedia): Promise<JsonRecord[]> {
  const parts: JsonRecord[] = [{ text: prompt }];
  if (media.video?.uri) {
    parts.push({ file_data: { mime_type: media.video.mimeType || 'video/mp4', file_uri: media.video.uri } });
  } else if (media.video?.blob) {
    const data = (await blobDataUrl(media.video.blob)).split(',', 2)[1];
    const mimeType = media.video.mimeType || media.video.blob.type || 'video/webm';
    parts.push({ inline_data: { mime_type: mimeType, data } });
  }
  for (const image of media.images) {
    const data = (await blobDataUrl(image)).split(',', 2)[1];
    parts.push({ inline_data: { mime_type: image.type || 'image/png', data } });
  }
  return parts;
}

async function conversationBody(profile: ModelProfile, prompt: string, media: WorkbenchMedia, systemPrompt?: string): Promise<JsonRecord> {
  if (profile.protocol === 'google_gemini') {
    return {
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      contents: [{ role: 'user', parts: await geminiParts(prompt, media) }],
    };
  }
  const messages: JsonRecord[] = systemPrompt ? [{ role: 'system', content: systemPrompt }] : [];
  messages.push({ role: 'user', content: await openAiContent(profile, prompt, media) });
  return { messages };
}

function applyStructuredMode<T>(
  profile: ModelProfile,
  body: JsonRecord,
  mode: 'native' | 'object' | 'prompt',
  schema: SchemaLike<T>,
): JsonRecord {
  const schemaHint = 'Return only valid JSON matching this schema: ' + JSON.stringify(schemaJson(schema));
  if (profile.protocol === 'google_gemini') {
    if (mode === 'native') {
      return { ...body, generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schemaJson(schema) } };
    }
    if (mode === 'object') return { ...body, generationConfig: { responseMimeType: 'application/json' } };
    return {
      ...body,
      contents: records(body.contents).map((item) => ({ ...item, parts: [...records(item.parts), { text: schemaHint }] })),
    };
  }
  if (mode === 'native') {
    return {
      ...body,
      response_format: { type: 'json_schema', json_schema: { name: 'walkthrough_output', strict: true, schema: schemaJson(schema) } },
    };
  }
  if (mode === 'object') return { ...body, response_format: { type: 'json_object' } };
  return {
    ...body,
    messages: records(body.messages).map((item) => item.role === 'user'
      ? { ...item, content: [...records(item.content), { type: 'text', text: schemaHint }] }
      : item),
  };
}

export async function buildWorkbenchRequestBody<T>(
  profile: ModelProfile,
  prompt: string,
  media: WorkbenchMedia,
  schema: SchemaLike<T>,
): Promise<JsonRecord> {
  const body = await conversationBody(profile, prompt, media);
  const mode = profile.capabilities.supportsStructuredOutput;
  if (mode === 'json_schema') return applyStructuredMode(profile, body, 'native', schema);
  if (mode === 'json_object') return applyStructuredMode(profile, body, 'object', schema);
  return body;
}

function providerMessage(raw: unknown, protocol: ModelProfile['protocol']): JsonRecord | undefined {
  const response = record(raw);
  if (protocol === 'google_gemini') return record(records(response?.candidates)[0]?.content);
  return record(records(response?.choices)[0]?.message);
}

function extractText(raw: unknown, protocol: ModelProfile['protocol']): string {
  if (typeof raw === 'string') return raw;
  const message = providerMessage(raw, protocol);
  if (!message) return JSON.stringify(raw) ?? '';
  if (protocol === 'google_gemini') {
    return records(message.parts).flatMap((part) => part.thought !== true && typeof part.text === 'string' ? [part.text] : []).join('');
  }
  if (typeof message.content === 'string') return message.content;
  return records(message.content).flatMap((part) => part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('');
}

function toolDefinitions() {
  return WorkbenchToolCallSchema.options.map(({ shape }) => {
    const { $schema: _schemaVersion, ...parameters } = schemaJson(shape.args);
    return {
      name: shape.tool.value,
      description: 'Walkthrough Lens ' + shape.tool.value + ' action',
      parameters,
    };
  });
}

function addToolDeclarations(profile: ModelProfile, body: JsonRecord, enabled: boolean): JsonRecord {
  const tools = toolDefinitions();
  if (profile.protocol === 'google_gemini') {
    return {
      ...body,
      tools: [{ function_declarations: tools.map(({ parameters, ...tool }) => ({ ...tool, parametersJsonSchema: parameters })) }],
      ...(enabled ? {} : { tool_config: { function_calling_config: { mode: 'NONE' } } }),
    };
  }
  return {
    ...body,
    tools: tools.map((tool) => ({ type: 'function', function: tool })),
    tool_choice: enabled ? 'auto' : 'none',
  };
}

function parseArguments(input: unknown): unknown {
  if (typeof input !== 'string') return input;
  try {
    return JSON.parse(input);
  } catch {
    return undefined;
  }
}

function extractInvocations(message: JsonRecord | undefined, protocol: ModelProfile['protocol']): WorkbenchToolInvocation[] {
  if (protocol === 'google_gemini') {
    return records(message?.parts).flatMap((part) => {
      const fn = record(part.functionCall);
      if (typeof fn?.name !== 'string') return [];
      return [{ ...(typeof fn.id === 'string' ? { id: fn.id } : {}), name: fn.name, args: fn.args }];
    });
  }
  return records(message?.tool_calls).flatMap((call) => {
    const fn = record(call.function);
    if (typeof call.id !== 'string' || call.id.length === 0 || typeof fn?.name !== 'string') return [];
    return [{ id: call.id, name: fn.name, args: parseArguments(fn.arguments) }];
  });
}

function parseJson(text: string, unwrapResult = true): unknown {
  const fence = String.fromCharCode(96).repeat(3);
  const trimmed = text.trim();
  const fenced = trimmed.startsWith(fence) && trimmed.endsWith(fence)
    ? trimmed.slice(3, -3).replace(/^json\s*/i, '')
    : trimmed;
  const parsed: unknown = JSON.parse(fenced);
  const envelope = record(parsed);
  return unwrapResult && envelope && Object.keys(envelope).length === 1 && 'result' in envelope
    ? envelope.result
    : parsed;
}

function unpackLegacyText(text: string): string {
  try {
    const parsed = parseJson(text, false);
    const envelope = record(parsed);
    if (!envelope || Object.keys(envelope).length !== 1 || !('result' in envelope)) return text;
    return typeof envelope.result === 'string' ? envelope.result : JSON.stringify(envelope.result);
  } catch {
    return text;
  }
}

function isStructuredFormatError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('status' in error && error.status !== 400 && error.status !== 422) return false;
  return /(?:\b(?:json_schema|json_object|schema|response_format)\b|responseJsonSchema|responseMimeType)/iu
    .test(error.message);
}

function extractToolTurn(
  profile: ModelProfile,
  raw: unknown,
  prompt: string,
  media: WorkbenchMedia,
  systemPrompt?: string,
): WorkbenchToolTurn {
  const message = providerMessage(raw, profile.protocol);
  const toolCalls = extractInvocations(message, profile.protocol);
  const content = unpackLegacyText(extractText(raw, profile.protocol));
  const finishReason = normalizeFinishReason(raw, profile.protocol);
  // Keep the native message whenever one exists: a truncated text-only turn still
  // needs its content replayed verbatim by continueWorkbenchConversation.
  if (message) {
    return { content, toolCalls, finishReason, nativeTurn: { protocol: profile.protocol, message, prompt, media, systemPrompt } };
  }
  return { content, toolCalls, finishReason };
}

async function requestTurn(
  profile: ModelProfile,
  body: JsonRecord,
  request: WorkbenchRequest,
  options: WorkbenchCompletionOptions,
): Promise<unknown> {
  options.signal?.throwIfAborted();
  if (!options.stream) return request(profile, body, { signal: options.signal });
  return requestWorkbenchStream(
    { requestCompletion: request, streamCompletion: options.stream },
    profile, body, (update) => {
      if (update.type === 'text_delta' || update.type === 'reasoning_delta') options.onDelta?.(update);
    }, options.signal, options.allowStreamFallback,
  );
}


function assistantEntry(profile: ModelProfile, turn: WorkbenchToolTurn): JsonRecord {
  const message = turn.nativeTurn?.message ?? {};
  if (profile.protocol === 'google_gemini') return { ...message, role: 'model', parts: records(message.parts) };
  const validIds = new Set(turn.toolCalls.map((call) => call.id));
  const assistant: JsonRecord = {
    role: 'assistant',
    content: message.content ?? null,
    tool_calls: records(message.tool_calls).filter((call) => typeof call.id === 'string' && validIds.has(call.id)),
  };
  if (typeof message.reasoning_content === 'string') assistant.reasoning_content = message.reasoning_content;
  return assistant;
}

function toolResultMessages(profile: ModelProfile, results: ReadonlyArray<WorkbenchToolResultEntry>): JsonRecord[] {
  if (profile.protocol === 'google_gemini') {
    return results.map(({ call, result }) => ({
      functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response: result },
    }));
  }
  return results.map(({ call, result }) => ({
    role: 'tool', tool_call_id: call.id, content: JSON.stringify(result),
  }));
}

/**
 * Replays the initial prompt plus every completed assistant round and its tool
 * results, then appends `tail` (the results of the latest round, or a resume
 * instruction) and requests the next assistant round with tools enabled.
 */
export async function continueWorkbenchConversation(
  profile: ModelProfile,
  initial: { prompt: string; media: WorkbenchMedia; systemPrompt?: string },
  history: ReadonlyArray<WorkbenchConversationEntry>,
  tail: WorkbenchConversationTail,
  request: WorkbenchRequest,
  options: WorkbenchCompletionOptions = {},
): Promise<WorkbenchToolTurn> {
  options.signal?.throwIfAborted();
  const systemPrompt = initial.systemPrompt ?? history[0]?.turn.nativeTurn?.systemPrompt;
  const base = await conversationBody(profile, initial.prompt, initial.media, systemPrompt);
  // Only a tool-capable model gets tool declarations; the non-tool continuation path must
  // never carry the legacy tools / tool_choice payload.
  const declareTools = profile.capabilities.supportsToolCalling;
  const tailPrompt = tail.kind === 'continue' ? tail.prompt ?? WORKBENCH_CONTINUE_PROMPT : tail.note;
  const tailParts = tail.kind === 'tool_results' ? toolResultMessages(profile, tail.results) : [];
  if (profile.protocol === 'google_gemini') {
    const contents: JsonRecord[] = [...records(base.contents)];
    for (const entry of history) {
      contents.push(assistantEntry(profile, entry.turn));
      const responses = toolResultMessages(profile, entry.results);
      if (responses.length) contents.push({ role: 'user', parts: responses });
    }
    const pending: JsonRecord[] = [...tailParts];
    if (tailPrompt) pending.push({ text: tailPrompt });
    if (pending.length) contents.push({ role: 'user', parts: pending });
    const raw = await requestTurn(
      profile, declareTools ? addToolDeclarations(profile, { ...base, contents }, true) : { ...base, contents }, request, { ...options, allowStreamFallback: false },
    );
    return extractToolTurn(profile, raw, tailPrompt ?? initial.prompt, initial.media, systemPrompt);
  }
  const messages: JsonRecord[] = [...records(base.messages)];
  for (const entry of history) {
    messages.push(assistantEntry(profile, entry.turn));
    messages.push(...toolResultMessages(profile, entry.results));
  }
  messages.push(...tailParts);
  if (tailPrompt) messages.push({ role: 'user', content: tailPrompt });
  const raw = await requestTurn(
    profile, declareTools ? addToolDeclarations(profile, { ...base, messages }, true) : { ...base, messages }, request, { ...options, allowStreamFallback: false },
  );
  return extractToolTurn(profile, raw, tailPrompt ?? initial.prompt, initial.media, systemPrompt);
}


/**
 * Streams a free-form Markdown answer without any JSON response contract so
 * long documents never need to be escaped inside a single JSON string.
 */
export async function completeWorkbenchMarkdown(
  profile: ModelProfile,
  prompt: string,
  media: WorkbenchMedia,
  request: WorkbenchRequest,
  options: WorkbenchCompletionOptions = {},
): Promise<{ markdown: string; finishReason?: WorkbenchFinishReason }> {
  const body = await conversationBody(profile, prompt, media, options.systemPrompt);
  const raw = await requestTurn(profile, body, request, options);
  return { markdown: extractText(raw, profile.protocol), finishReason: normalizeFinishReason(raw, profile.protocol) };
}

export async function completeWorkbench<T>(
  profile: ModelProfile,
  prompt: string,
  media: WorkbenchMedia,
  request: WorkbenchRequest,
  schema: SchemaLike<T>,
  options: WorkbenchCompletionOptions = {},
): Promise<T> {
  const initial = await conversationBody(profile, prompt, media, options.systemPrompt);
  const modes: Array<'native' | 'object' | 'prompt'> = profile.capabilities.supportsStructuredOutput === 'json_schema'
    ? ['native', 'object', 'prompt']
    : profile.capabilities.supportsStructuredOutput === 'json_object'
      ? ['object', 'prompt']
      : ['prompt'];
  let lastError: unknown;
  let lastFinishReason: WorkbenchFinishReason | undefined;
  for (const mode of modes) {
    options.signal?.throwIfAborted();
    const body = applyStructuredMode(profile, initial, mode, schema);
    let raw: unknown;
    try {
      raw = await requestTurn(profile, body, request, {
        ...options,
        onDelta: (update) => {
          if (update.type === 'reasoning_delta' || update.type === 'text_delta') options.onDelta?.(update);
        },
      });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!isStructuredFormatError(error)) throw error;
      lastError = error;
      continue;
    }
    try {
      const text = extractText(raw, profile.protocol);
      lastFinishReason = normalizeFinishReason(raw, profile.protocol);
      options.onFinishReason?.(lastFinishReason);
      // A token-limit cut cannot be repaired by weakening the output contract, so
      // hand the partial text back immediately instead of burning more requests.
      if (lastFinishReason === 'length' || lastFinishReason === 'max_tokens') {
        throw new WorkbenchTruncatedError(text, lastFinishReason, undefined);
      }
      const candidate = mode === 'prompt' && options.parseText ? options.parseText(text) : parseJson(text);
      const parsed = schema.safeParse(candidate);
      if (parsed.success) return parsed.data;
      lastError = parsed.error;
    } catch (error) {
      if (error instanceof WorkbenchTruncatedError) throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('模型未返回符合 schema 的 JSON');
}
