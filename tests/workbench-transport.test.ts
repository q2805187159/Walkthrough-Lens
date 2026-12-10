import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import * as transport from '../src/background/workbenchTransport';
import type { ModelProfile } from '../src/types/schema';

const {
  completeWorkbench, completeWorkbenchMarkdown, buildWorkbenchRequestBody, normalizeFinishReason,
} = transport;

const capability = {
  supportsNativeVideo: 'none' as const,
  supportsMixedVideoAndImage: false,
  supportsMultiImage: true,
  maxImagesPerTurn: 8,
  supportsNativeAudio: false,
  supportsStructuredOutput: 'json_schema' as const,
  supportsToolCalling: false,
  maxPayloadMB: 20,
};
const profile: ModelProfile = {
  id: 'p', profileName: 'p', protocol: 'openai_compatible', baseUrl: 'https://example.test/v1',
  modelId: 'model', customHeaders: {}, extraBody: {}, capabilities: capability, builtIn: false,
};
const image = new Blob(['image'], { type: 'image/png' });
const video = new Blob(['video'], { type: 'video/webm' });

describe('workbench transport', () => {
  it('builds OpenAI image content and a native JSON schema body', async () => {
    const body = await buildWorkbenchRequestBody(profile, 'inspect', { images: [image] }, z.object({ title: z.string() }));
    expect(body.messages).toBeDefined();
    expect(body.response_format).toMatchObject({ type: 'json_schema' });
    expect(JSON.stringify(body)).toContain('data:image/png;base64');
  });

  it('keeps GLM public video mutually exclusive with images', async () => {
    const glm = { ...profile, modelId: 'glm-4.6v', capabilities: { ...capability, supportsNativeVideo: 'public_video_url' as const } };
    const body = await buildWorkbenchRequestBody(glm, 'inspect', { images: [image], video: { uri: 'https://cdn.test/a.mp4' } }, z.object({ ok: z.boolean() }));
    expect(JSON.stringify(body)).toContain('video_url');
    expect(JSON.stringify(body)).not.toContain('image/png');
  });

  it('uses Gemini file URI and inline video formats', async () => {
    const gemini = { ...profile, protocol: 'google_gemini' as const, capabilities: { ...capability, supportsNativeVideo: 'gemini_files_api' as const } };
    const uriBody = await buildWorkbenchRequestBody(gemini, 'inspect', { images: [], video: { uri: 'files/123' } }, z.object({ ok: z.boolean() }));
    expect(JSON.stringify(uriBody)).toContain('file_data');
    const inlineBody = await buildWorkbenchRequestBody(gemini, 'inspect', { images: [], video: { blob: video } }, z.object({ ok: z.boolean() }));
    expect(JSON.stringify(inlineBody)).toContain('inline_data');
  });

  it('falls back from schema to object and validates the extracted result', async () => {
    const request = vi.fn()
      .mockRejectedValueOnce(new Error('schema unsupported'))
      .mockResolvedValueOnce({ choices: [{ message: { content: '{"title":"done"}' } }] });
    const result = await completeWorkbench(profile, 'inspect', { images: [] }, request, z.object({ title: z.string() }));
    expect(result).toEqual({ title: 'done' });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[1]).toMatchObject({ response_format: { type: 'json_object' } });
  });

  it('returns a typed authentication failure without retrying alternative output formats', async () => {
    const error = Object.assign(new Error('模型密钥无效，请核对 API Key'), { status: 401 });
    const request = vi.fn().mockRejectedValue(error);
    await expect(completeWorkbench(profile, 'inspect', { images: [] }, request, z.object({ title: z.string() })))
      .rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not retry a truncated stream with a different output format', async () => {
    const stream = vi.fn().mockResolvedValueOnce(new Response(': keepalive\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    }));
    await expect(completeWorkbench(
      profile, 'inspect', { images: [] }, vi.fn(), z.object({ title: z.string() }), { stream },
    )).rejects.toThrow('模型流式响应提前中断');
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('forwards reasoning and text deltas from structured output streams', async () => {
    const reasoningEvent = JSON.stringify({ choices: [{ delta: { reasoning_content: 'checking' } }] });
    const textEvent = JSON.stringify({
      choices: [{ delta: { content: '{"title":"done"}' }, finish_reason: 'stop' }],
    });
    const stream = vi.fn().mockResolvedValue(new Response(
      'data: ' + reasoningEvent + '\n\n' + 'data: ' + textEvent + '\n\n' + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    ));
    const onDelta = vi.fn();
    const result = await completeWorkbench(
      profile, 'inspect', { images: [] }, vi.fn(), z.object({ title: z.string() }), { stream, onDelta },
    );
    expect(result).toEqual({ title: 'done' });
    expect(onDelta.mock.calls).toEqual([
      [{ type: 'reasoning_delta', delta: 'checking' }],
      [{ type: 'text_delta', delta: '{"title":"done"}' }],
    ]);
  });

  it('normalizes upstream finish reasons for both protocols', () => {
    expect(normalizeFinishReason({ choices: [{ finish_reason: 'length' }] }, 'openai_compatible')).toBe('length');
    expect(normalizeFinishReason({ choices: [{ finish_reason: 'tool_calls' }] }, 'openai_compatible')).toBe('tool_calls');
    expect(normalizeFinishReason({ choices: [{ finish_reason: 'content_filter' }] }, 'openai_compatible')).toBe('content_filter');
    expect(normalizeFinishReason({ choices: [{ finish_reason: null }] }, 'openai_compatible')).toBeUndefined();
    expect(normalizeFinishReason({ candidates: [{ finishReason: 'STOP' }] }, 'google_gemini')).toBe('stop');
    expect(normalizeFinishReason({ candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'google_gemini')).toBe('max_tokens');
    expect(normalizeFinishReason({ candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] }, 'google_gemini')).toBe('other');
    expect(normalizeFinishReason({ candidates: [{}] }, 'google_gemini')).toBeUndefined();
  });

  it('streams native markdown for the document path without any response_format or JSON config', async () => {
    const stream = vi.fn().mockResolvedValue(new Response(
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '# Title\n' } }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Body' }, finish_reason: 'length' }] }) + '\n\n'
      + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } },
    ));
    const request = vi.fn();
    const onDelta = vi.fn();
    const result = await completeWorkbenchMarkdown(profile, 'write', { images: [] }, request, { stream, onDelta });
    expect(result).toEqual({ markdown: '# Title\nBody', finishReason: 'length' });
    expect(request).not.toHaveBeenCalled();
    expect(stream.mock.calls[0]?.[1]).not.toHaveProperty('response_format');
    expect(onDelta.mock.calls.map(([delta]) => delta.delta)).toEqual(['# Title\n', 'Body']);
    const gemini = { ...profile, protocol: 'google_gemini' as const };
    const geminiRequest = vi.fn().mockResolvedValue({ candidates: [{ content: { parts: [{ text: '## Section' }] }, finishReason: 'STOP' }] });
    await expect(completeWorkbenchMarkdown(gemini, 'write', { images: [] }, geminiRequest))
      .resolves.toEqual({ markdown: '## Section', finishReason: 'stop' });
    expect(geminiRequest.mock.calls[0]?.[1]).not.toHaveProperty('generationConfig');
    expect(geminiRequest.mock.calls[0]?.[1]).not.toHaveProperty('tools');
  });
});
