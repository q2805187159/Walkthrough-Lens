import { describe, expect, it, vi } from 'vitest';
import {
  toPiModel,
  toThinkingLevel,
  createWorkbenchStreamFn,
} from '../src/ai/piModelAdapter';
import type { ModelProfile } from '../src/types/schema';

const profile: ModelProfile = {
  id: 'fixture-profile', profileName: 'Fixture', protocol: 'openai_compatible',
  baseUrl: 'https://fixture.example/v1', modelId: 'fixture-model',
  customHeaders: {}, extraBody: {}, builtIn: false,
  capabilities: {
    supportsNativeVideo: 'none', supportsMixedVideoAndImage: false,
    supportsMultiImage: true, maxImagesPerTurn: 8, supportsNativeAudio: false,
    supportsStructuredOutput: 'prompt_fallback', supportsToolCalling: true, maxPayloadMB: 20,
  },
};

const zeroUsage = () => ({
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const userText = (text: string) => ({ role: 'user' as const, content: text, timestamp: 0 });

/**
 * pi's `TranscriptContext` is branded and produced by its own `normalizeContext()`;
 * tests build one by cast, which is the documented way to supply a context from outside.
 */
function ctx(messages: unknown[], extra: Record<string, unknown> = {}) {
  return { messages, ...extra } as never;
}

/** `StreamFn` may return the stream or a promise of it; tests always await. */
async function open(fn: ReturnType<typeof createWorkbenchStreamFn>, model: ReturnType<typeof toPiModel>, context: never, options?: { signal?: AbortSignal }) {
  return await fn(model, context, options as never);
}

async function collect(stream: AsyncIterable<{ type: string }>): Promise<string[]> {
  const types: string[] = [];
  for await (const event of stream) types.push(event.type);
  return types;
}

describe('toPiModel / toThinkingLevel', () => {
  it('maps a profile to a pi model with image input only when the profile allows it', () => {
    const noImage = toPiModel({ ...profile, capabilities: { ...profile.capabilities, maxImagesPerTurn: 0 } });
    expect(noImage).toMatchObject({ id: 'fixture-model', provider: 'walkthrough', baseUrl: 'https://fixture.example/v1' });
    expect(noImage.input).toEqual(['text']);
    expect(toPiModel(profile).input).toEqual(['text', 'image']);
    expect(toPiModel(profile).api).toBe('walkthrough-openai_compatible');
  });

  it.each([
    // pi's agent ThinkingLevel has no 'off'; the Off depth is applied to the request body
    // by modelProxy.completionBody, so the agent-level proxy is 'minimal'.
    ['off', 'minimal'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['default', 'medium'], [undefined, 'medium'],
  ] as const)('maps thinking depth %s to pi level %s', (depth, level) => {
    expect(toThinkingLevel(depth)).toBe(level);
  });
});

describe('createWorkbenchStreamFn', () => {
  it('forwards text deltas and terminates with a done event carrying stopReason length', async () => {
    const sse = new Response([
      'data: {"choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"length"}]}',
      'data: [DONE]', '', '',
    ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
    const streamFn = createWorkbenchStreamFn({ request: vi.fn(), stream: async () => sse });
    const stream = await open(streamFn, toPiModel(profile), ctx([userText('hi')]));
    const seen: string[] = [];
    for await (const event of stream) seen.push(event.type === 'text_delta' ? event.delta : event.type);
    expect(seen).toEqual(['start', 'text_start', 'Hel', 'lo', 'done']);
    const result = await stream.result();
    expect(result.stopReason).toBe('length');
    expect(result.content).toEqual([{ type: 'text', text: 'Hello' }]);
  });

  it('forwards reasoning deltas as thinking and maps finish_reason tool_calls to toolUse', async () => {
    const sse = new Response([
      'data: {"choices":[{"delta":{"reasoning_content":"思考中"}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"create_item","arguments":"{\\"title\\":\\"A\\"}"}}]},"finish_reason":"tool_calls"}]}',
      'data: [DONE]', '', '',
    ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
    const streamFn = createWorkbenchStreamFn({ request: vi.fn(), stream: async () => sse });
    const stream = await open(streamFn, toPiModel(profile), ctx([userText('hi')]));
    const seen: string[] = [];
    for await (const event of stream) {
      if (event.type === 'thinking_delta') seen.push('thinking:' + event.delta);
      else if (event.type === 'toolcall_end') seen.push('tool:' + event.toolCall.name + ':' + JSON.stringify(event.toolCall.arguments));
    }
    expect(seen).toEqual(['thinking:思考中', 'tool:create_item:{"title":"A"}']);
    const result = await stream.result();
    expect(result.stopReason).toBe('toolUse');
    expect(result.content).toEqual(expect.arrayContaining([
      { type: 'thinking', thinking: '思考中' },
      { type: 'toolCall', id: 'c1', name: 'create_item', arguments: { title: 'A' } },
    ]));
  });

  it('treats a reply that carries tool calls as toolUse even when the gateway reports finish_reason stop', async () => {
    // Some OpenAI-compatible gateways end a tool-calling reply with "stop" instead of
    // "tool_calls". The tool calls still decide the loop: reporting stop would drop them.
    for (const finish of ['stop', null, 'end_turn']) {
      const request = vi.fn().mockResolvedValue({ choices: [{ finish_reason: finish, message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'create_item', arguments: '{"title":"A","confidence":0.9}' } }] } }] });
      const stream = await open(createWorkbenchStreamFn({ request }), toPiModel(profile), ctx([userText('hi')]));
      const result = await stream.result();
      expect(result.stopReason).toBe('toolUse');
      expect(result.content).toEqual([expect.objectContaining({ type: 'toolCall', id: 'c1', name: 'create_item' })]);
    }
  });

  it('encodes a rejected request as an error event instead of throwing', async () => {
    const streamFn = createWorkbenchStreamFn({ request: vi.fn().mockRejectedValue(new Error('HTTP 401')), stream: undefined });
    const stream = await open(streamFn, toPiModel(profile), ctx([userText('hi')]));
    // Request-time failures follow `start` per the pi protocol ("after `start`, failures also terminate with `error`").
    expect(await collect(stream)).toEqual(['start', 'error']);
    const result = await stream.result();
    expect(result.stopReason).toBe('error');
    expect(result.errorMessage).toContain('HTTP 401');
  });

  it('encodes an abort as stopReason aborted and never throws', async () => {
    const controller = new AbortController();
    const streamFn = createWorkbenchStreamFn({
      request: vi.fn(async (_profile: ModelProfile, _body: Record<string, unknown>, signal?: AbortSignal) => {
        controller.abort();
        signal?.throwIfAborted();
        return {};
      }),
    });
    const stream = await open(streamFn, toPiModel(profile), ctx([userText('hi')]), { signal: controller.signal });
    expect(await collect(stream)).toEqual(['start', 'error']);
    expect((await stream.result()).stopReason).toBe('aborted');
  });

  it('terminates a pre-aborted run with error directly, without a start event', async () => {
    const controller = new AbortController();
    controller.abort();
    const request = vi.fn();
    const streamFn = createWorkbenchStreamFn({ request });
    const stream = await open(streamFn, toPiModel(profile), ctx([userText('hi')]), { signal: controller.signal });
    expect(await collect(stream)).toEqual(['error']);
    expect((await stream.result()).stopReason).toBe('aborted');
    expect(request).not.toHaveBeenCalled();
  });

  it('builds an OpenAI body from the transcript: images as data URLs, tool results with matching ids, tools declared', async () => {
    const request = vi.fn().mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
    const streamFn = createWorkbenchStreamFn({ request });
    const messages = [
      { role: 'system' as const, content: '你是整理助手', toolsAdded: [{ name: 'create_item', description: 'd', parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } }], timestamp: 0 },
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'look' }, { type: 'image' as const, data: 'AAAA', mimeType: 'image/png' }], timestamp: 1 },
      {
        role: 'assistant' as const, content: [{ type: 'toolCall' as const, id: 'c1', name: 'create_item', arguments: { title: 'x' } }],
        api: 'walkthrough-openai_compatible' as const, provider: 'walkthrough', model: 'fixture-model',
        usage: zeroUsage() as never, stopReason: 'toolUse' as const, timestamp: 2,
      },
      { role: 'toolResult' as const, toolCallId: 'c1', toolName: 'create_item', content: [{ type: 'text' as const, text: 'created' }], isError: false, timestamp: 3 },
    ];
    await collect(await open(streamFn, toPiModel(profile), ctx(messages)));
    const body = request.mock.calls[0]![1] as { messages: Array<Record<string, unknown>>; tools: unknown };
    expect(body.messages[0]).toMatchObject({ role: 'system', content: '你是整理助手' });
    expect(JSON.stringify(body.messages[1])).toContain('data:image/png;base64,AAAA');
    expect(body.messages[2]).toMatchObject({ role: 'assistant' });
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'created' });
    expect(body.tools).toEqual([expect.objectContaining({ type: 'function', function: expect.objectContaining({ name: 'create_item' }) })]);
  });

  it('strips image parts for GLM video-exclusive turns when a video is present', async () => {
    const glm: ModelProfile = { ...profile, capabilities: { ...profile.capabilities, supportsNativeVideo: 'public_video_url' } };
    const request = vi.fn().mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
    const streamFn = createWorkbenchStreamFn({ request });
    const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'look' }, { type: 'image' as const, data: 'AAAA', mimeType: 'image/png' }], timestamp: 0 }];
    await collect(await open(streamFn, toPiModel(glm), ctx(messages, { videoUrl: 'https://cdn.example/clip.mp4' })));
    const body = request.mock.calls[0]![1] as { messages: unknown[] };
    expect(JSON.stringify(body)).not.toContain('image/png');
    expect(JSON.stringify(body)).toContain('https://cdn.example/clip.mp4');
  });


  it('maps Gemini safety and recitation stops to error instead of a clean stop', async () => {
    const gemini: ModelProfile = { ...profile, protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' };
    for (const finishReason of ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT']) {
      const request = vi.fn().mockResolvedValue({ candidates: [{ content: { role: 'model', parts: [{ text: 'blocked' }] }, finishReason }] });
      const stream = await open(createWorkbenchStreamFn({ request }), toPiModel(gemini), ctx([userText('hi')]));
      expect((await stream.result()).stopReason).toBe('error');
    }
    const ok = vi.fn().mockResolvedValue({ candidates: [{ content: { role: 'model', parts: [{ text: 'fine' }] }, finishReason: 'STOP' }] });
    const stream = await open(createWorkbenchStreamFn({ request: ok }), toPiModel(gemini), ctx([userText('hi')]));
    expect((await stream.result()).stopReason).toBe('stop');
  });
  it('builds a Gemini body with systemInstruction, inline_data and functionResponse', async () => {
    const gemini: ModelProfile = { ...profile, protocol: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' };
    const request = vi.fn().mockResolvedValue({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] });
    const streamFn = createWorkbenchStreamFn({ request });
    const messages = [
      { role: 'system' as const, content: 'sys', timestamp: 0 },
      { role: 'user' as const, content: [{ type: 'image' as const, data: 'AAAA', mimeType: 'image/webp' }], timestamp: 1 },
      {
        role: 'assistant' as const, content: [{ type: 'toolCall' as const, id: 'c1', name: 'create_item', arguments: { title: 'x' } }],
        api: 'walkthrough-google_gemini' as const, provider: 'walkthrough', model: 'fixture-model', usage: zeroUsage() as never, stopReason: 'toolUse' as const, timestamp: 2,
      },
      { role: 'toolResult' as const, toolCallId: 'c1', toolName: 'create_item', content: [{ type: 'text' as const, text: 'created' }], isError: false, timestamp: 3 },
    ];
    await collect(await open(streamFn, toPiModel(gemini), ctx(messages)));
    const body = request.mock.calls[0]![1] as { systemInstruction: { parts: unknown[] }; contents: Array<Record<string, unknown>> };
    expect(body.systemInstruction.parts).toEqual([{ text: 'sys' }]);
    expect(JSON.stringify(body.contents[0])).toContain('"inline_data"');
    expect(body.contents[2]).toMatchObject({ role: 'user', parts: [expect.objectContaining({ functionResponse: expect.objectContaining({ name: 'create_item' }) })] });
    const final = await open(streamFn, toPiModel(gemini), ctx(messages));
    expect((await final.result()).stopReason).toBe('stop');
  });

  it('retains Gemini functionCall with unique id when streaming emits thought text first, and merges adjacent user turns', async () => {
    const gemini: ModelProfile = {
      ...profile,
      protocol: 'google_gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      modelId: 'gemini-2.5-flash',
    };
    const sse = new Response([
      'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: '分析画面中', thought: true }] } }] }),
      'data: ' + JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              functionCall: { name: 'init_report', args: { title: '测试', subtitle: '结论' } },
              thoughtSignature: 'sig-123',
            }],
          },
          finishReason: 'STOP',
        }],
      }),
      '',
    ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });

    const streamFn = createWorkbenchStreamFn({ request: vi.fn(), stream: async () => sse });
    const stream = await open(streamFn, toPiModel(gemini), ctx([userText('hi')]));
    const result = await stream.result();
    expect(result.stopReason).toBe('toolUse');
    const toolCall = result.content.find((b) => b.type === 'toolCall');
    expect(toolCall).toBeDefined();
    expect(toolCall && toolCall.type === 'toolCall' ? toolCall.id : '').toMatch(/^gemini-call-/);
    expect(toolCall && toolCall.type === 'toolCall' ? toolCall.name : '').toBe('init_report');

    // Verify adjacent user turns (two tool results + image) merge into a single user turn in Gemini contents
    const request = vi.fn().mockResolvedValue({ candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }] });
    const replayStream = createWorkbenchStreamFn({ request });
    const replayMessages = [
      userText('start'),
      result,
      { role: 'toolResult' as const, toolCallId: toolCall!.type === 'toolCall' ? toolCall!.id : 'c1', toolName: 'request_extra_frame', content: [{ type: 'text' as const, text: 'ok' }, { type: 'image' as const, data: 'AAAA', mimeType: 'image/webp' }], isError: false, timestamp: 3 },
      { role: 'toolResult' as const, toolCallId: 'c2', toolName: 'get_current_report', content: [{ type: 'text' as const, text: '{}' }], isError: false, timestamp: 4 },
    ];
    await collect(await open(replayStream, toPiModel(gemini), ctx(replayMessages)));
    const body = request.mock.calls[0]![1] as { contents: Array<{ role: string; parts: unknown[] }> };
    // Never two consecutive 'user' turns!
    for (let i = 1; i < body.contents.length; i += 1) {
      expect(body.contents[i]!.role === 'user' && body.contents[i - 1]!.role === 'user').toBe(false);
    }
    expect(JSON.stringify(body.contents[1])).toContain('sig-123');
  });

  it('replays reasoning_content on assistant turns for deepseek-reasoner tool calls', async () => {
    const deepseek: ModelProfile = {
      ...profile,
      modelId: 'deepseek-reasoner',
      baseUrl: 'https://api.deepseek.com/v1',
    };
    const request = vi.fn().mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] });
    const streamFn = createWorkbenchStreamFn({ request });
    const messages = [
      userText('check'),
      {
        role: 'assistant' as const,
        content: [
          { type: 'thinking' as const, thinking: '先读取上下文再调工具' },
          { type: 'toolCall' as const, id: 'call_ds1', name: 'init_report', arguments: { title: 'T', subtitle: 'S' } },
        ],
        api: 'walkthrough-openai_compatible' as const,
        provider: 'walkthrough',
        model: 'deepseek-reasoner',
        usage: zeroUsage() as never,
        stopReason: 'toolUse' as const,
        timestamp: 1,
      },
      { role: 'toolResult' as const, toolCallId: 'call_ds1', toolName: 'init_report', content: [{ type: 'text' as const, text: 'ok' }], isError: false, timestamp: 2 },
    ];
    await collect(await open(streamFn, toPiModel(deepseek), ctx(messages)));
    const body = request.mock.calls[0]![1] as { messages: Array<Record<string, unknown>> };
    expect(body.messages[1]).toMatchObject({
      role: 'assistant',
      reasoning_content: '先读取上下文再调工具',
    });
  });

  it('repairs fenced/trailing-comma tool JSON and surfaces __wlParseError on unparseable JSON instead of empty object', async () => {
    const request = vi.fn().mockResolvedValue({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'c_repair', type: 'function', function: { name: 'init_report', arguments: '```json\n{"title":"修复成功","subtitle":"ok",}\n```' } },
            { id: 'c_broken', type: 'function', function: { name: 'init_report', arguments: '{"title":"未闭合' } },
          ],
        },
      }],
    });
    const stream = await open(createWorkbenchStreamFn({ request }), toPiModel(profile), ctx([userText('hi')]));
    const result = await stream.result();
    const calls = result.content.filter((b) => b.type === 'toolCall');
    expect(calls[0]?.arguments).toEqual({ title: '修复成功', subtitle: 'ok' });
    expect(calls[1]?.arguments).toHaveProperty('__wlParseError');
  });

  it('extracts real provider usage and cacheRead tokens from OpenAI SSE and Gemini usageMetadata', async () => {
    const openAiSse = new Response([
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":1500,"completion_tokens":200,"total_tokens":1700,"prompt_tokens_details":{"cached_tokens":900}}}',
      'data: [DONE]',
      '',
    ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
    const stream = await open(
      createWorkbenchStreamFn({ request: vi.fn(), stream: async () => openAiSse }),
      toPiModel(profile),
      ctx([userText('hi')]),
    );
    const openAiResult = await stream.result();
    expect(openAiResult.usage).toMatchObject({
      input: 1500,
      output: 200,
      cacheRead: 900,
      totalTokens: 1700,
    });

    const geminiProfile: ModelProfile = {
      ...profile,
      protocol: 'google_gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      modelId: 'gemini-2.5-flash',
    };
    const geminiRequest = vi.fn().mockResolvedValue({
      candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount: 3000,
        candidatesTokenCount: 250,
        thoughtsTokenCount: 150,
        cachedContentTokenCount: 1200,
        totalTokenCount: 3400,
      },
    });
    const gemStream = await open(
      createWorkbenchStreamFn({ request: geminiRequest }),
      toPiModel(geminiProfile),
      ctx([userText('hi')]),
    );
    const gemResult = await gemStream.result();
    expect(gemResult.usage).toMatchObject({
      input: 3000,
      output: 400,
      cacheRead: 1200,
      totalTokens: 3400,
    });
  });

  it('retries transient 429/502 failures on the same model inside createWorkbenchStreamFn and notifies onRetryScheduled', async () => {
    const { ModelEndpointError } = await import('../src/background/modelProxy');
    let attempt = 0;
    const onRetryScheduled = vi.fn();
    const request = vi.fn().mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) throw new ModelEndpointError(429, 'Too Many Requests', 10);
      if (attempt === 2) throw new ModelEndpointError(503, 'Service Unavailable');
      return {
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '重试后成功' } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      };
    });
    const streamFn = createWorkbenchStreamFn({
      request,
      retry: { enabled: true, maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20, sleep: async () => undefined },
      onRetryScheduled,
    });
    const stream = await open(streamFn, toPiModel(profile), ctx([userText('hi')]));
    const result = await stream.result();
    expect(result.stopReason).toBe('stop');
    expect(result.content).toEqual([{ type: 'text', text: '重试后成功' }]);
    expect(request).toHaveBeenCalledTimes(3);
    expect(onRetryScheduled).toHaveBeenCalledTimes(2);
  });
});
