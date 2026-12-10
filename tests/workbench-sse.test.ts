import { describe, expect, it, vi } from 'vitest';
import { consumeWorkbenchSse } from '../src/background/workbenchSse';

function streamResponse(events: string, chunkBytes = 3): Response {
  const bytes = new TextEncoder().encode(events);
  return new Response(new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
        controller.enqueue(bytes.slice(offset, offset + chunkBytes));
      }
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

describe('workbench SSE', () => {
  it('decodes UTF-8, CRLF and multiline events and reconstructs fragmented OpenAI calls', async () => {
    const emit = vi.fn();
    const response = streamResponse(
      ': heartbeat\r\n\r\n'
      + 'data: {"choices":[\r\ndata: {"delta":{"content":"检查","reasoning_content":"想法"}}]}\r\n\r\n'
      + 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"request_extra_frame","arguments":"{\\"timestampMs\\":"}}]}}]}\n\n'
      + 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1500}"}}]},"finish_reason":"tool_calls"}]}\n\n'
      + 'data: [DONE]\n\n',
    );
    await expect(consumeWorkbenchSse(response, 'openai_compatible', emit)).resolves.toMatchObject({
      choices: [{ message: {
        role: 'assistant',
        content: '检查',
        tool_calls: [{ id: 'call_1', type: 'function', function: {
          name: 'request_extra_frame',
          arguments: '{"timestampMs":1500}',
        } }],
      } }],
    });
    expect(emit.mock.calls).toEqual([
      [{ type: 'reasoning_delta', delta: '想法' }],
      [{ type: 'text_delta', delta: '检查' }],
    ]);
  });

  it('preserves Gemini model parts and thought signatures while streaming distinct text and thoughts', async () => {
    const emit = vi.fn();
    const call = { functionCall: { id: 'f1', name: 'request_extra_frame', args: { timestampMs: 1500 } }, thoughtSignature: 'signed' };
    const response = streamResponse([
      { candidates: [{ content: { parts: [{ text: '想法', thought: true }, { text: '检查' }] } }] },
      { candidates: [{ content: { parts: [call] }, finishReason: 'STOP' }] },
    ].map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
    await expect(consumeWorkbenchSse(response, 'google_gemini', emit)).resolves.toMatchObject({
      candidates: [{ content: { role: 'model', parts: [{ text: '想法', thought: true }, { text: '检查' }, call] } }],
    });
    expect(emit.mock.calls).toEqual([
      [{ type: 'reasoning_delta', delta: '想法' }],
      [{ type: 'text_delta', delta: '检查' }],
    ]);
  });

  it('rejects a zero-output incomplete stream, accepts non-empty EOF without [DONE], and conceals provider error fields', async () => {
    await expect(consumeWorkbenchSse(
      streamResponse(': keepalive\n\ndata: ping\n\n'),
      'openai_compatible',
      vi.fn(),
    )).rejects.toThrow('模型流式响应提前中断');
    await expect(consumeWorkbenchSse(
      streamResponse('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),
      'openai_compatible',
      vi.fn(),
    )).resolves.toMatchObject({ choices: [{ finish_reason: 'stop', message: { content: 'partial' } }] });
    await expect(consumeWorkbenchSse(
      streamResponse('data: {"error":{"message":"key should not escape"}}\n\n'),
      'openai_compatible',
      vi.fn(),
      undefined,
      (detail) => detail.replace('key should not escape', '[REDACTED]'),
    )).rejects.toThrow(/^\[REDACTED\]$/);
  });

  it('handles nullish fields, repeated tool names, inline <think> tags, and OpenRouter delta.reasoning', async () => {
    const emit = vi.fn();
    const response = streamResponse(
      'data: {"choices":[{"delta":{"content":null,"reasoning":"先想一下","tool_calls":null}}]}\n\n'
      + 'data: {"choices":[{"delta":{"content":"<think>内联思考</think>正式回复","tool_calls":[{"index":0,"id":null,"function":{"name":"add_report_block","arguments":"{\\"blockType\\":\\"narrative\\""}}]}}]}\n\n'
      + 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"add_report_block","arguments":",\\"payload\\":{\\"body\\":\\"ok\\"}}"}}]},"finish_reason":"tool_calls"}]}\n\n'
      + 'data: [DONE]\n\n',
      5,
    );
    const result = await consumeWorkbenchSse(response, 'openai_compatible', emit);
    expect(result).toMatchObject({
      choices: [{
        message: {
          content: '正式回复',
          reasoning_content: '先想一下内联思考',
          tool_calls: [{
            id: 'call_9',
            function: {
              name: 'add_report_block',
              arguments: '{"blockType":"narrative","payload":{"body":"ok"}}',
            },
          }],
        },
      }],
    });
    const reasoning = emit.mock.calls.filter(([e]) => e.type === 'reasoning_delta').map(([e]) => e.delta).join('');
    const text = emit.mock.calls.filter(([e]) => e.type === 'text_delta').map(([e]) => e.delta).join('');
    expect(reasoning).toBe('先想一下内联思考');
    expect(text).toBe('正式回复');
  });

  it('keeps the upstream finish reason in the aggregated response for both protocols', async () => {
    await expect(consumeWorkbenchSse(
      streamResponse('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'),
      'openai_compatible',
      vi.fn(),
    )).resolves.toMatchObject({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }] });
    await expect(consumeWorkbenchSse(
      streamResponse('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'cut' }] }, finishReason: 'MAX_TOKENS' }] }) + '\n\n'),
      'google_gemini',
      vi.fn(),
    )).resolves.toMatchObject({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'cut' }] } }] });
  });

  it('cancels a blocked response reader when the user stops', async () => {
    const cancel = vi.fn();
    const controller = new AbortController();
    const response = new Response(new ReadableStream({ cancel }));
    const result = consumeWorkbenchSse(response, 'openai_compatible', vi.fn(), controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('preserves trailing OpenAI usage (including cached_tokens) and Gemini usageMetadata across SSE chunks', async () => {
    const openAiResp = streamResponse(
      'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\n'
      + 'data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":350,"total_tokens":1550,"prompt_tokens_details":{"cached_tokens":800}}}\n\n'
      + 'data: [DONE]\n\n',
      64,
    );
    await expect(consumeWorkbenchSse(openAiResp, 'openai_compatible', vi.fn())).resolves.toMatchObject({
      choices: [{ finish_reason: 'stop', message: { content: '完成' } }],
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 350,
        total_tokens: 1550,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    });

    const geminiResp = streamResponse(
      'data: ' + JSON.stringify({
        candidates: [{ content: { parts: [{ text: '搞定' }] }, finishReason: 'STOP' }],
        usageMetadata: {
          promptTokenCount: 2400,
          candidatesTokenCount: 410,
          thoughtsTokenCount: 190,
          cachedContentTokenCount: 1000,
          totalTokenCount: 3000,
        },
      }) + '\n\n',
      64,
    );
    await expect(consumeWorkbenchSse(geminiResp, 'google_gemini', vi.fn())).resolves.toMatchObject({
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount: 2400,
        candidatesTokenCount: 410,
        thoughtsTokenCount: 190,
        cachedContentTokenCount: 1000,
        totalTokenCount: 3000,
      },
    });
  });

  it('throws a retryable StreamIdleTimeoutError and cancels reader when stream stalls mid-flight', async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    const promise = consumeWorkbenchSse(
      response,
      'openai_compatible',
      vi.fn(),
      undefined,
      (d) => d,
      { idleTimeoutMs: 40 },
    );
    await expect(promise).rejects.toMatchObject({ name: 'StreamIdleTimeoutError' });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
