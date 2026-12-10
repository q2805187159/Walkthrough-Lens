/**
 * Background-only model endpoint proxy.  The options and side-panel pages pass
 * profile ids to this module.  This module is the only place where a stored
 * API key is converted into an HTTP header.
 */
import { endpointOriginPattern } from '../shared/analysisProtocol';
import { modelThinkingParameters } from '../shared/modelThinking';
import { redactSensitiveText } from '../privacy/redactor';
import { parseRetryAfterMs } from './agentResilience';
import {
  assignModelRole,
  getModelRoleAssignments,
  listModelProfiles,
  saveModelProfile,
  updateModelCapabilities,
  updateModelProfile,
  deleteModelProfile,
  type ModelRole,
} from '../storage/modelProfiles';
import type { KeyValueStorage } from '../storage/kvStorage';
import { DEFAULT_MAX_OUTPUT_TOKENS, ModelProfileSchema, type ModelCapabilityProfile, type ModelProfile } from '../types/schema';

export type ModelProxyProfile = ModelProfile;
export type ModelProxyFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ModelProxyDeps {
  profiles?: () => Promise<ModelProfile[]>;
  hasPermission: (originPattern: string) => Promise<boolean>;
  fetchImpl?: ModelProxyFetch;
  storage?: KeyValueStorage;
}

export interface ModelListResult {
  models: string[];
}

const MASKED_CREDENTIAL_HEADER = '••••••••';
const CREDENTIAL_HEADER_NAME = /authorization|token|secret|password|api.?key|cookie|credential/i;

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

function profileSummary(profile: ModelProfile) {
  const { apiKey, ...safeProfile } = profile;
  const customHeaders = Object.fromEntries(
    Object.entries(profile.customHeaders).map(([name, value]) =>
      CREDENTIAL_HEADER_NAME.test(name)
        ? [name, MASKED_CREDENTIAL_HEADER]
        : [name, value],
    ),
  );
  return { ...safeProfile, customHeaders, hasKey: Boolean(apiKey) };
}

function restoreCredentialHeaders(
  profile: ModelProfile,
  existing: ModelProfile | undefined,
): ModelProfile {
  if (!existing) return profile;
  const sameEndpoint = sameOrigin(profile.baseUrl, existing.baseUrl);
  const customHeaders = { ...profile.customHeaders };
  for (const [name, value] of Object.entries(customHeaders)) {
    if (!CREDENTIAL_HEADER_NAME.test(name) || value !== MASKED_CREDENTIAL_HEADER) continue;
    if (sameEndpoint && existing.customHeaders[name] !== undefined) {
      customHeaders[name] = existing.customHeaders[name]!;
    } else {
      delete customHeaders[name];
    }
  }
  return { ...profile, customHeaders };
}

export interface ProbeResult {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  error?: string;
  capabilities?: Partial<ModelCapabilityProfile>;
  tested?: ['text'];
}

export interface ModelRequestOptions {
  signal?: AbortSignal;
}

export const MODEL_PROXY_TIMEOUT_MS = 180_000;
const DISCOVERY_TIMEOUT_MS = 20_000;
const MAX_ERROR_BODY_BYTES = 16 * 1024;
const MAX_ERROR_DETAIL_LENGTH = 500;
const HTTP_HINTS: Partial<Record<number, string>> = {
  401: '模型密钥无效，请核对 API Key',
  403: '端点拒绝访问，请核对密钥权限与账户',
  404: '请核对模型 ID 和服务路径',
  413: '请求载荷过大，请切换为关键帧模式或减少图片',
  429: '服务限流或余额不足，请检查用量和账户余额',
};

export class ModelEndpointError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ModelEndpointError';
  }
}

export function modelRequestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

export function throwIfModelRequestAborted(signal: AbortSignal): void {
  if (signal.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError') {
    throw new DOMException('模型服务请求超时，请重试或调整请求超时时间', 'TimeoutError');
  }
  signal.throwIfAborted();
}

function withoutTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function modelsUrl(profile: ModelProfile): string {
  const base = withoutTrailingSlash(profile.baseUrl);
  if (profile.protocol !== 'google_gemini') return `${base}/models`;
  return /\/v1(?:beta)?$/i.test(base) ? `${base}/models` : `${base}/v1beta/models`;
}

function completionUrl(profile: ModelProfile, stream: boolean): string {
  const base = withoutTrailingSlash(profile.baseUrl);
  if (profile.protocol === 'google_gemini') {
    const versionedBase = /\/v1(?:beta)?$/i.test(base) ? base : `${base}/v1beta`;
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    return `${versionedBase}/models/${encodeURIComponent(profile.modelId)}:${method}`;
  }
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function headersFor(profile: ModelProfile): Headers {
  const headers = new Headers(profile.customHeaders);
  headers.set('content-type', 'application/json');
  if (profile.apiKey) {
    if (profile.protocol === 'google_gemini') headers.set('x-goog-api-key', profile.apiKey);
    else headers.set('authorization', `Bearer ${profile.apiKey}`);
  }
  return headers;
}

function parseModelIds(profile: ModelProfile, value: unknown): string[] {
  if (profile.protocol === 'google_gemini') {
    const models = (value as { models?: unknown } | null)?.models;
    if (!Array.isArray(models)) return [];
    return models.flatMap((item) => {
      const name = typeof item === 'object' && item !== null && 'name' in item
        ? (item as { name?: unknown }).name
        : undefined;
      return typeof name === 'string' ? [name.replace(/^models\//, '')] : [];
    });
  }
  const data = (value as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    const id = typeof item === 'object' && item !== null && 'id' in item
      ? (item as { id?: unknown }).id
      : undefined;
    return typeof id === 'string' ? [id] : [];
  });
}

function hasTextCompletion(profile: ModelProfile, value: unknown): boolean {
  const root = object(value);
  const isGemini = profile.protocol === 'google_gemini';
  const entries = isGemini ? root?.candidates : root?.choices;
  const first = Array.isArray(entries) ? object(entries[0]) : undefined;
  if (isGemini) {
    const parts = object(first?.content)?.parts;
    return Array.isArray(parts) && parts.some((part) => {
      const item = object(part);
      return typeof item?.text === 'string' && Boolean(item.text.trim());
    });
  }
  const msg = object(first?.message);
  const content = msg?.content;
  if (typeof content === 'string' && content.trim()) return true;
  if (Array.isArray(content) && content.some((part) => {
    const item = object(part);
    return typeof item?.text === 'string' && Boolean(item.text.trim());
  })) return true;
  const reasoning = msg?.reasoning_content ?? msg?.reasoning;
  return typeof reasoning === 'string' && Boolean(reasoning.trim());
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const result = await response.json().then(
    (body: unknown) => ({ body }),
    (error: unknown) => ({ error }),
  );
  throwIfModelRequestAborted(signal);
  if ('error' in result) {
    if (result.error instanceof SyntaxError) throw new Error('模型服务返回的响应不是有效 JSON，请检查服务路径');
    throw new Error('读取模型服务响应失败，请检查网络后重试');
  }
  return result.body;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function sanitizeModelErrorDetail(text: string, profile: ModelProfile): string {
  const headers = Object.values(profile.customHeaders);
  const authorizationTokens = headers.flatMap((value) => {
    const token = /^(?:Bearer|Basic)\s+(\S+)$/i.exec(value)?.[1];
    return token ? [token] : [];
  });
  const secrets = [profile.apiKey ?? '', ...headers, ...authorizationTokens]
    .filter(Boolean)
    .flatMap((value) => [value, encodeURIComponent(value)])
    .sort((first, second) => second.length - first.length);
  const redacted = secrets.reduce((value, secret) => value.replaceAll(secret, '[REDACTED]'), text);
  const withoutUrlCredentials = redacted.replace(
    /([?&](?:key|api[_-]?key|access[_-]?token|auth(?:orization)?|token|signature|sig)=)[^&#\s"'<>]+/gi,
    '$1[REDACTED]',
  );
  return redactSensitiveText(withoutUrlCredentials).replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_DETAIL_LENGTH);
}

async function readErrorText(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let remaining = MAX_ERROR_BODY_BYTES;
  let text = '';
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      const chunk = value.subarray(0, remaining);
      remaining -= chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
    return text;
  } finally {
    if (remaining === 0) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function errorDetail(text: string): string {
  const body = text.trim();
  if (body.startsWith('<')) return '';
  try {
    const parsed: unknown = JSON.parse(body);
    const data = object(parsed);
    const nested = object(data?.error);
    return [nested?.message, data?.message, data?.detail, data?.error, parsed]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0) ?? '';
  } catch {
    return body;
  }
}

export async function modelResponseError(response: Response, profile: ModelProfile, signal: AbortSignal): Promise<ModelEndpointError> {
  const retryAfterMs = parseRetryAfterMs(response.headers);
  const body = await readErrorText(response).catch(() => '');
  throwIfModelRequestAborted(signal);
  const detail = sanitizeModelErrorDetail(errorDetail(body), profile);
  const hint = HTTP_HINTS[response.status];
  const message = [`模型端点请求失败（HTTP ${response.status}）`, hint, detail].filter(Boolean).join('。');
  return new ModelEndpointError(response.status, message, retryAfterMs);
}

/** Output-token limits to try in order when the provider rejects the injected default. */
const OUTPUT_TOKEN_FALLBACKS = [8192, 4096] as const;
const OPENAI_REASONING_MODEL = /^(?:(?:openai\/)?o[134](?:-|$)|(?:openai\/)?gpt-5)/i;
const TOKEN_LIMIT_ERROR = /max_(?:completion_|output_)?tokens|maxOutputTokens/i;
const TOKEN_LIMIT_REJECTION = /exceeds?|greater|less than|maximum|too large|at most|cannot|invalid|range|超过|范围|上限|不能大于|最大/i;

function usesCompletionTokens(profile: ModelProfile): boolean {
  return OPENAI_REASONING_MODEL.test(profile.modelId.trim());
}

/**
 * Applies the output-token limit for a profile. An explicit user or caller
 * value is left exactly where it was placed so endpoint dialects stay honoured.
 */
function applyOutputTokens(profile: ModelProfile, request: Record<string, unknown>, limit: number): void {
  if (profile.protocol === 'google_gemini') {
    const generation = { ...object(request.generationConfig) };
    if (generation.maxOutputTokens !== undefined) return;
    generation.maxOutputTokens = limit;
    request.generationConfig = generation;
    return;
  }
  const completionKey = usesCompletionTokens(profile) ? 'max_completion_tokens' : 'max_tokens';
  const otherKey = completionKey === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
  if (request[completionKey] !== undefined || request[otherKey] !== undefined) return;
  request[completionKey] = limit;
}

function tokenLimitExceeded(error: unknown): boolean {
  if (!(error instanceof ModelEndpointError) || (error.status !== 400 && error.status !== 422)) return false;
  return TOKEN_LIMIT_ERROR.test(error.message) && TOKEN_LIMIT_REJECTION.test(error.message);
}

const STREAM_OPTIONS_REJECTION = /\bstream_options\b|\binclude_usage\b/i;

function streamOptionsRejected(error: unknown): boolean {
  if (!(error instanceof ModelEndpointError) || (error.status !== 400 && error.status !== 422)) return false;
  return STREAM_OPTIONS_REJECTION.test(error.message);
}

/** Chooses the next lower limit to retry, or undefined when the current one was explicit or already lowest. */
function nextOutputTokenLimit(_profile: ModelProfile, current: number, explicit: boolean): number | undefined {
  if (explicit) return undefined;
  return OUTPUT_TOKEN_FALLBACKS.find((candidate) => candidate < current);
}

function completionBody(
  profile: ModelProfile,
  body: Record<string, unknown>,
  stream: boolean,
  outputTokens?: number,
  skipThinking = false,
  includeStreamUsage = true,
) {
  const {
    model: _model,
    stream: _stream,
    stream_options: _streamOptions,
    response_format: _responseFormat,
    tools: _tools,
    tool_choice: _toolChoice,
    toolConfig: _toolConfig,
    tool_config: _toolConfigSnake,
    contents: _contents,
    messages: _messages,
    systemInstruction: _systemInstruction,
    system_instruction: _systemInstructionSnake,
    generationConfig,
    generation_config: generationConfigSnake,
    ...extraBody
  } = profile.extraBody;
  const request = { ...extraBody, ...body };
  const depth = profile.thinkingDepth;
  const selectedThinking = skipThinking || depth === undefined ? undefined : modelThinkingParameters(profile, depth);
  const thinking = selectedThinking?.useRawOverrides ? undefined : selectedThinking;
  if (skipThinking) {
    for (const key of ['reasoning_effort', 'thinking', 'reasoning', 'enable_thinking']) {
      delete request[key];
    }
    // Probe supplies its own explicit 64-token cap; strip conflicting extraBody token keys.
    if (body.max_completion_tokens !== undefined) delete request.max_tokens;
    if (body.max_tokens !== undefined) delete request.max_completion_tokens;
  } else if (thinking) {
    delete request.reasoning_effort;
    const previousThinking = object(request.thinking);
    delete request.thinking;
    delete request.enable_thinking;
    delete request.reasoning;
    if (thinking.effort) request.reasoning_effort = thinking.effort;
    if (thinking.toggle) request.thinking = { ...previousThinking, type: thinking.toggle };
    else if (thinking.preserveThinkingHistory && typeof previousThinking?.clear_thinking === 'boolean') {
      request.thinking = { clear_thinking: previousThinking.clear_thinking };
    }
    if (typeof thinking.enableThinking === 'boolean') {
      request.enable_thinking = thinking.enableThinking;
    }
    if (thinking.openRouterReasoning) {
      request.reasoning = thinking.openRouterReasoning;
    }
    if (thinking.withoutSampling) {
      for (const key of ['temperature', 'top_p', 'logprobs', 'top_logprobs']) delete request[key];
    }
  }
  if (profile.protocol !== 'google_gemini') {
    request.model = profile.modelId;
    if (stream) {
      request.stream = true;
      if (includeStreamUsage && request.stream_options === undefined) {
        request.stream_options = { include_usage: true };
      }
    }
    applyOutputTokens(profile, request, outputTokens ?? profile.capabilities.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS);
    return request;
  }
  const extraGeneration = { ...object(generationConfigSnake), ...object(generationConfig) };
  for (const key of ['responseMimeType', 'responseSchema', 'responseJsonSchema', 'response_mime_type', 'response_schema', 'response_json_schema']) {
    delete extraGeneration[key];
  }
  const suppliedGeneration = object(body.generationConfig);
  const generation = { ...extraGeneration, ...suppliedGeneration };
  if (skipThinking) {
    delete generation.thinking_config;
    delete generation.thinkingConfig;
    delete request.generation_config;
  } else if (thinking) {
    const config = {
      ...object(extraGeneration.thinking_config), ...object(extraGeneration.thinkingConfig),
      ...object(suppliedGeneration?.thinking_config), ...object(suppliedGeneration?.thinkingConfig),
    };
    for (const key of ['thinkingLevel', 'thinkingBudget', 'thinking_level', 'thinking_budget']) delete config[key];
    delete generation.thinking_config;
    delete generation.thinkingConfig;
    delete request.generation_config;
    Object.assign(config, thinking.google);
    if (Object.keys(config).length > 0) generation.thinkingConfig = config;
  }
  if (Object.keys(generation).length > 0) request.generationConfig = generation;
  else delete request.generationConfig;
  delete request.model;
  applyOutputTokens(profile, request, outputTokens ?? profile.capabilities.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS);
  return request;
}

export async function resolveModelProfile(
  input: string | ModelProfile,
  profiles: () => Promise<ModelProfile[]>,
): Promise<ModelProfile> {
  if (typeof input !== 'string') return input;
  const profile = (await profiles()).find((item) => item.id === input);
  if (!profile) throw new Error('所选模型配置不存在');
  return profile;
}

export function createModelProxy(deps: ModelProxyDeps) {
  const loadProfiles = deps.profiles ?? (() => listModelProfiles());
  const fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const cachedTokenLimits = new Map<string, number>();
  const omitStreamOptionsProfiles = new Set<string>();

  const resolve = (input: string | ModelProfile) => resolveModelProfile(input, loadProfiles);

  async function ensurePermission(profile: ModelProfile): Promise<void> {
    const origin = endpointOriginPattern(profile.baseUrl);
    if (!(await deps.hasPermission(origin))) throw new Error('请先授权访问所选模型服务的域名');
  }

  async function fetchModel(profile: ModelProfile, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    throwIfModelRequestAborted(signal);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init, headers: headersFor(profile), credentials: 'omit', redirect: 'error', signal,
      });
    } catch {
      throwIfModelRequestAborted(signal);
      throw new Error('无法连接模型服务，请检查网络和服务地址');
    }
    throwIfModelRequestAborted(signal);
    if (!response.ok) throw await modelResponseError(response, profile, signal);
    return response;
  }

  async function listModels(input: string | ModelProfile): Promise<ModelListResult> {
    const profile = await resolve(input);
    await ensurePermission(profile);
    const signal = modelRequestSignal(DISCOVERY_TIMEOUT_MS);
    const response = await fetchModel(profile, modelsUrl(profile), { method: 'GET' }, signal);
    return { models: parseModelIds(profile, await readJson(response, signal)) };
  }

  /** Whether the request carried an explicit user/caller token limit that must not be degraded. */
  function hasExplicitOutputTokens(profile: ModelProfile, body: Record<string, unknown>): boolean {
    if (profile.protocol === 'google_gemini') {
      const extra = { ...object(profile.extraBody.generationConfig), ...object(profile.extraBody.generation_config) };
      return extra.maxOutputTokens !== undefined || object(body.generationConfig)?.maxOutputTokens !== undefined;
    }
    const keys = usesCompletionTokens(profile) ? ['max_completion_tokens', 'max_tokens'] : ['max_tokens', 'max_completion_tokens'];
    return keys.some((key) => profile.extraBody[key] !== undefined || body[key] !== undefined);
  }

  async function fetchCompletion(
    profile: ModelProfile,
    body: Record<string, unknown>,
    stream: boolean,
    signal: AbortSignal,
    skipThinking = false,
  ): Promise<Response> {
    throwIfModelRequestAborted(signal);
    await ensurePermission(profile);
    const explicit = skipThinking || hasExplicitOutputTokens(profile, body);
    const baseLimit = profile.capabilities.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const cached = explicit ? undefined : cachedTokenLimits.get(profile.id);
    let limit = cached !== undefined ? Math.min(baseLimit, cached) : baseLimit;
    let includeStreamUsage = stream && profile.protocol !== 'google_gemini' && !omitStreamOptionsProfiles.has(profile.id);
    for (;;) {
      throwIfModelRequestAborted(signal);
      let response: Response;
      try {
        response = await fetchImpl(completionUrl(profile, stream), {
          method: 'POST',
          body: JSON.stringify(completionBody(profile, body, stream, limit, skipThinking, includeStreamUsage)),
          headers: headersFor(profile), credentials: 'omit', redirect: 'error', signal,
        });
      } catch {
        throwIfModelRequestAborted(signal);
        throw new Error('无法连接模型服务，请检查网络和服务地址');
      }
      throwIfModelRequestAborted(signal);
      if (response.ok) {
        if (!explicit && limit < baseLimit) {
          cachedTokenLimits.set(profile.id, limit);
        }
        return response;
      }
      const error = await modelResponseError(response, profile, signal);
      if (includeStreamUsage && streamOptionsRejected(error)) {
        omitStreamOptionsProfiles.add(profile.id);
        includeStreamUsage = false;
        continue;
      }
      if (!tokenLimitExceeded(error)) throw error;
      const next = nextOutputTokenLimit(profile, limit, explicit);
      if (next === undefined) throw error;
      limit = next;
    }
  }

  async function requestCompletion(input: string | ModelProfile, body: Record<string, unknown>, options: ModelRequestOptions = {}): Promise<unknown> {
    const profile = await resolve(input);
    const signal = modelRequestSignal(profile.timeoutMs ?? MODEL_PROXY_TIMEOUT_MS, options.signal);
    return readJson(await fetchCompletion(profile, body, false, signal), signal);
  }

  async function streamCompletion(input: string | ModelProfile, body: Record<string, unknown>, options: ModelRequestOptions = {}): Promise<Response> {
    const profile = await resolve(input);
    const headerTimeoutMs = profile.timeoutMs ?? MODEL_PROXY_TIMEOUT_MS;
    const controller = new AbortController();
    const onCallerAbort = () => {
      controller.abort(options.signal?.reason ?? new DOMException('已停止生成', 'AbortError'));
    };
    if (options.signal?.aborted) {
      onCallerAbort();
    } else {
      options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    }
    const headerTimer = setTimeout(() => {
      controller.abort(new DOMException('模型服务请求超时，请重试或调整请求超时时间', 'TimeoutError'));
    }, headerTimeoutMs);
    try {
      return await fetchCompletion(profile, body, true, controller.signal);
    } catch (error) {
      options.signal?.removeEventListener('abort', onCallerAbort);
      throw error;
    } finally {
      clearTimeout(headerTimer);
    }
  }

  async function probe(input: string | ModelProfile, verifyText = false): Promise<ProbeResult> {
    const started = Date.now();
    try {
      const profile = await resolve(input);
      const body = profile.protocol === 'google_gemini'
        ? { contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 64 } }
        : {
          messages: [{ role: 'user', content: 'ping' }],
          ...(usesCompletionTokens(profile) ? { max_completion_tokens: 64 } : { max_tokens: 64 }),
        };
      const signal = modelRequestSignal(DISCOVERY_TIMEOUT_MS);
      const response = await fetchCompletion(profile, body, false, signal, true);
      const completion = await readJson(response, signal);
      if (verifyText && !hasTextCompletion(profile, completion)) throw new Error('上游未返回有效的文本响应，请核对模型 ID 和服务路径。');
      return {
        ok: true,
        status: response.status,
        latencyMs: Date.now() - started,
        ...(verifyText ? { tested: ['text'] } : { capabilities: {
          supportsStructuredOutput: profile.capabilities.supportsStructuredOutput,
          maxImagesPerTurn: profile.capabilities.maxImagesPerTurn,
          supportsNativeVideo: profile.capabilities.supportsNativeVideo,
          supportsToolCalling: profile.capabilities.supportsToolCalling,
        } }),
      };
    } catch (error) {
      return {
        ok: false,
        status: error instanceof ModelEndpointError ? error.status : undefined,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : '模型端点不可用',
      };
    }
  }

  async function restoreDraftCredentials(input: ModelProfile): Promise<ModelProfile> {
    const existing = (await loadProfiles()).find(({ id, builtIn }) => id === input.id && !builtIn);
    const retained = restoreCredentialHeaders(input, existing);
    if (existing && sameOrigin(input.baseUrl, existing.baseUrl)) {
      return { ...retained, apiKey: input.apiKey || existing.apiKey };
    }
    return retained;
  }

  async function probeDraft(input: ModelProfile): Promise<ProbeResult> {
    return probe(await restoreDraftCredentials(ModelProfileSchema.parse(input)), true);
  }

  async function listModelsDraft(input: ModelProfile): Promise<ModelListResult> {
    return listModels(await restoreDraftCredentials(input));
  }
  return {
    listProfiles: async () => (await loadProfiles()).map(profileSummary),
    saveProfile: async (raw: unknown) => {
      const profile = ModelProfileSchema.parse(raw);
      const existing = (await loadProfiles()).find((item) => item.id === profile.id);
      if (existing?.builtIn || profile.builtIn) throw new Error('内置模型预设不可覆盖');
      const profileWithRetainedHeaders = restoreCredentialHeaders(profile, existing);
      const profileForSave = existing && !sameOrigin(profile.baseUrl, existing.baseUrl)
        ? { ...profileWithRetainedHeaders, apiKey: profile.apiKey }
        : profileWithRetainedHeaders;
      const saved = existing
        ? await updateModelProfile(profile.id, profileForSave, deps.storage)
        : await saveModelProfile(profileForSave, deps.storage);
      cachedTokenLimits.delete(profile.id);
      omitStreamOptionsProfiles.delete(profile.id);
      return profileSummary(saved);
    },
    deleteProfile: async (id: string) => {
      cachedTokenLimits.delete(id);
      omitStreamOptionsProfiles.delete(id);
      await deleteModelProfile(id, deps.storage);
      return { ok: true };
    },
    listModels,
    listModelsDraft,
    probe,
    probeDraft,
    requestCompletion,
    streamCompletion,
    updateCapabilities: async (id: string, patch: Partial<ModelCapabilityProfile>) => {
      cachedTokenLimits.delete(id);
      return updateModelCapabilities(id, patch, deps.storage);
    },
    assignRole: async (role: ModelRole, id: string) => {
      await assignModelRole(role, id, deps.storage);
      return { role, profileId: id };
    },
    getRoleAssignments: () => getModelRoleAssignments(deps.storage),
  };
}

